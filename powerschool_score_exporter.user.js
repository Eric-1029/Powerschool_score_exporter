// ==UserScript==
// @name         PowerSchool Assessment Score Export
// @namespace    https://github.com/Eric-1029/Powerschool_score_exporter
// @version      1.2.0
// @description  Extract assignment scores from PowerSchool Details by Assessment pages.
// @match        https://sishrsb.ednet.ns.ca/guardian/viewbyassessment.html*
// @run-at       document-idle
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @license      MIT
// @updateURL    https://github.com/Eric-1029/Powerschool_score_exporter/raw/refs/heads/main/powerschool_score_exporter.user.js
// @downloadURL  https://github.com/Eric-1029/Powerschool_score_exporter/raw/refs/heads/main/powerschool_score_exporter.user.js
// ==/UserScript==
(function () {
  'use strict';

  const PANEL_ID = 'ps-assessment-score-export-panel';
  const STYLE_ID = 'ps-assessment-score-export-style';
  const STATUS_ID = 'ps-assessment-score-export-status';
  const OUTPUT_ID = 'ps-assessment-score-export-output';
  const REFRESH_ID = 'ps-assessment-score-export-refresh';
  const METHOD_ID = 'ps-assessment-score-export-method';
  const IGNORE_EXCLUSION_ID = 'ps-assessment-score-export-ignore-exclusion';
  const COPY_ID = 'ps-assessment-score-export-copy';
  const RESET_WEIGHTS_ID = 'ps-assessment-score-export-reset-weights';
  const WEIGHTS_ID = 'ps-assessment-score-export-weights';
  const TOGGLE_ID = 'ps-assessment-score-export-toggle';
  const MARK_ID = 'ps-assessment-score-export-mark';
  const WEIGHTS_STORAGE_PREFIX = 'ps-assessment-score-export:weights:';

  const METHODS = ['auto', 'weighted', 'points'];
  const METHOD_LABELS = {
    auto: 'Auto',
    weighted: 'Category weights',
    points: 'Total points',
  };
  const WEIGHT_SOURCE_LABELS = {
    plan: 'Evaluation Plan',
    equal: 'Equal (no plan match)',
    custom: 'Custom',
  };

  // Tampermonkey runs this script in a sandbox, so page globals such as the page's
  // jQuery are only reachable through unsafeWindow.
  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  let pluginEnabled = false;
  let ignoreFinalGradeExclusion = false;
  let calcMethod = 'auto';
  let powerSchoolMark = null;
  let latestReport = '';

  function normalizeText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[char]);
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function formatNumber(value) {
    return String(round2(value));
  }

  function formatPercent12(value) {
    return Number(value).toFixed(12);
  }

  // PowerSchool shows the In-Progress Mark rounded half up to a whole number.
  function roundMark(value) {
    return Math.round(value + 1e-9);
  }

  function computePercent(numerator, denominator) {
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
      return null;
    }

    return round2((numerator / denominator) * 100);
  }

  function parseScore(rawText) {
    const text = normalizeText(rawText).replace(/,/g, '');
    const match = text.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*\/\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/);

    if (!match) {
      return { raw: text, numerator: null, denominator: null };
    }

    const numerator = Number(match[1]);
    const denominator = Number(match[2]);

    if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) {
      return { raw: text, numerator: null, denominator: null };
    }

    return { raw: text, numerator, denominator };
  }

  function escapeTsv(value) {
    return normalizeText(value).replace(/\t/g, ' ');
  }

  function isElementVisible(element) {
    if (!element) {
      return false;
    }

    // PowerSchool renders each status icon with an inline display style.
    if (element.style && element.style.display) {
      return element.style.display !== 'none';
    }

    // Computed style is only meaningful for nodes in the document; DataTables keeps
    // rows that are filtered out or on other pages detached.
    if (element.isConnected && typeof window.getComputedStyle === 'function') {
      return window.getComputedStyle(element).display !== 'none';
    }

    return false;
  }

  const STATUS_FLAGS = [
    ['collected', 'Collected'],
    ['late', 'Late'],
    ['missing', 'Missing'],
    ['exempt', 'Exempt'],
    ['absent', 'Absent'],
    ['incomplete', 'Incomplete'],
    ['included', 'Not in final grade'],
  ];

  function isStatusVisible(row, className) {
    return isElementVisible(row.querySelector(`img.${className}`));
  }

  function getTable() {
    return document.querySelector('#maintable');
  }

  function getHeaderIndexes(table) {
    const headerTexts = Array.from(table.querySelectorAll('thead th')).map((header) => normalizeText(header.textContent));

    const findIndex = (pattern, fallback) => {
      const index = headerTexts.findIndex((text) => pattern.test(text));
      return index >= 0 ? index : fallback;
    };

    return {
      dateIndex: findIndex(/^Due Date$/i, 0),
      categoryIndex: findIndex(/^Category$/i, 1),
      assessmentIndex: findIndex(/^Assessment$/i, 2),
    };
  }

  function getExcludeReason(row, hasScore) {
    if (isStatusVisible(row, 'exempt')) {
      return 'exempt';
    }

    if (isStatusVisible(row, 'absent')) {
      return 'absent';
    }

    if (!ignoreFinalGradeExclusion && isStatusVisible(row, 'included')) {
      return 'not in final grade';
    }

    // PowerSchool leaves assessments without a score out of the mark, whatever
    // their flags (Collected, Incomplete, Missing, ...).
    if (!hasScore) {
      return 'no score';
    }

    return null;
  }

  function extractRowFromElement(row, indexes) {
    // DataTables renders a single placeholder cell when the table is empty.
    if (row.querySelector('td.dataTables_empty')) {
      return null;
    }

    const cells = Array.from(row.querySelectorAll('td'));

    if (cells.length < 3) {
      return null;
    }

    const assessmentCell = cells[indexes.assessmentIndex];
    const assessmentLink = assessmentCell?.querySelector('a.dialogM') || assessmentCell?.querySelector('a');
    const scoreCell = cells[Math.max(cells.length - 2, 0)];
    const score = parseScore(scoreCell?.textContent);
    const hasScore = Number.isFinite(score.numerator) && Number.isFinite(score.denominator);

    return {
      dueDate: normalizeText(cells[indexes.dateIndex]?.textContent),
      category: normalizeText(cells[indexes.categoryIndex]?.textContent) || '(No category)',
      assessment: normalizeText(assessmentLink?.textContent || assessmentCell?.textContent),
      scoreText: score.raw,
      numerator: score.numerator,
      denominator: score.denominator,
      percent: computePercent(score.numerator, score.denominator),
      flags: STATUS_FLAGS.filter(([className]) => isStatusVisible(row, className)).map(([, label]) => label),
      excludeReason: getExcludeReason(row, hasScore),
    };
  }

  function getDataTableApi(table) {
    // The page loads DataTables onto a jQuery instance that it then hands to
    // `$m` via jQuery.noConflict(), so the global `jQuery` may lack the plugin.
    const candidates = [pageWindow.$m, pageWindow.jQuery, pageWindow.$, window.jQuery];

    for (const jq of candidates) {
      try {
        if (typeof jq === 'function' && jq.fn && jq.fn.dataTable && jq.fn.dataTable.isDataTable(table)) {
          return jq(table).DataTable();
        }
      } catch (error) {
        // Try the next candidate.
      }
    }

    return null;
  }

  function showAllRows(table, api) {
    if (api) {
      try {
        if (api.page.len() !== -1) {
          api.page.len(-1).draw(false);
        }
        return;
      } catch (error) {
        console.warn('[PowerSchool] Could not set page length via DataTables API:', error);
      }
    }

    const select = document.querySelector(`#${table.id}_length select`);
    const hasAllOption = select && Array.from(select.options).some((option) => option.value === '-1');

    if (hasAllOption && select.value !== '-1') {
      select.value = '-1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function getTableTotalRows(table) {
    // "Showing 1 to 25 of 40" or "Showing 1 to 5 of 5 (filtered from 40 total records)".
    const info = normalizeText(document.getElementById(`${table.id}_info`)?.textContent).replace(/,/g, '');
    const match = info.match(/filtered from (\d+)/i) || info.match(/\bof (\d+)/i);
    return match ? Number(match[1]) : null;
  }

  function extractRows(table) {
    const api = getDataTableApi(table);
    showAllRows(table, api);

    const indexes = getHeaderIndexes(table);
    // With the API, read every row: the mark must not depend on the Search box or
    // column filters. Without it, read the rows that are in the DOM.
    const nodes = api ? api.rows({ search: 'none' }).nodes().toArray() : Array.from(table.querySelectorAll('tbody tr'));

    return nodes
      .map((row) => extractRowFromElement(row, indexes))
      .filter(Boolean)
      .map((row, index) => ({ rowNumber: index + 1, ...row }));
  }

  function getCourseKey() {
    const params = new URLSearchParams(location.search);
    return params.get('frn') || params.get('coursename') || location.pathname;
  }

  function loadCustomWeights() {
    try {
      const saved = JSON.parse(localStorage.getItem(WEIGHTS_STORAGE_PREFIX + getCourseKey()) || 'null');
      return saved && typeof saved === 'object' ? saved : {};
    } catch (error) {
      return {};
    }
  }

  function saveCustomWeights(weights) {
    try {
      if (weights) {
        localStorage.setItem(WEIGHTS_STORAGE_PREFIX + getCourseKey(), JSON.stringify(weights));
      } else {
        localStorage.removeItem(WEIGHTS_STORAGE_PREFIX + getCourseKey());
      }
    } catch (error) {
      console.warn('[PowerSchool] Could not save category weights:', error);
    }
  }

  function getPlanHeading() {
    return Array.from(document.querySelectorAll('h2')).find((heading) =>
      /^Assessment and Evaluation Plan$/i.test(normalizeText(heading.textContent))
    );
  }

  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'TR', 'TD', 'TH', 'TABLE', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

  function collectLines(node, parts) {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.nodeValue);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE || node.tagName === 'SCRIPT' || node.tagName === 'STYLE') {
      return;
    }

    if (node.tagName === 'BR') {
      parts.push('\n');
      return;
    }

    const isBlock = BLOCK_TAGS.has(node.tagName);
    if (isBlock) {
      parts.push('\n');
    }
    node.childNodes.forEach((child) => collectLines(child, parts));
    if (isBlock) {
      parts.push('\n');
    }
  }

  // Reads lines such as "Geometry: 30%" or "Module 1: Components and Concepts (45%)"
  // from the teacher's Assessment and Evaluation Plan.
  function parsePlanWeights() {
    const heading = getPlanHeading();
    const parts = [];

    for (let node = heading?.nextElementSibling; node && node.tagName !== 'H2'; node = node.nextElementSibling) {
      collectLines(node, parts);
    }

    return parts
      .join('')
      .split('\n')
      .map((line) => normalizeText(line))
      .map((line) => line.match(/^(.*?[A-Za-z].*?)[\s:(\u2013\u2014-]*(\d+(?:\.\d+)?)\s*%\s*\)?$/))
      .filter(Boolean)
      .map((match) => ({ label: normalizeText(match[1]), weight: Number(match[2]) }))
      .filter((entry) => entry.weight > 0);
  }

  const STOP_WORDS = new Set(['and', 'the', 'of', 'a', 'an', 'to', 'for', 'with', 'in', 'on', 'module', 'unit', 'part', 'section']);

  function nameTokens(text) {
    return new Set(
      normalizeText(text)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token && !/^\d+$/.test(token) && !STOP_WORDS.has(token))
        .map((token) => (token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token))
    );
  }

  function matchPlanEntry(categoryName, entries) {
    const categoryTokens = nameTokens(categoryName);
    let best = null;
    let bestScore = 0;
    let tied = false;

    for (const entry of entries) {
      const entryTokens = nameTokens(entry.label);
      const score = Array.from(categoryTokens).filter((token) => entryTokens.has(token)).length;

      if (score > bestScore) {
        best = entry;
        bestScore = score;
        tied = false;
      } else if (score > 0 && score === bestScore) {
        tied = true;
      }
    }

    return bestScore > 0 && !tied ? best : null;
  }

  function resolveWeights(categories) {
    const custom = loadCustomWeights();
    const planEntries = parsePlanWeights();
    const planMatches = new Map(categories.map((category) => [category.name, matchPlanEntry(category.name, planEntries)]));
    // Plan weights are only usable if every category that has counted work matched one.
    const planUsable = categories.every((category) => category.possible <= 0 || planMatches.get(category.name));

    for (const category of categories) {
      const customWeight = Number(custom[category.name]);
      const planEntry = planMatches.get(category.name);

      if (Object.prototype.hasOwnProperty.call(custom, category.name) && Number.isFinite(customWeight) && customWeight >= 0) {
        category.weight = customWeight;
        category.weightSource = 'custom';
      } else if (planUsable && planEntry) {
        category.weight = planEntry.weight;
        category.weightSource = 'plan';
        category.planLabel = planEntry.label;
      } else if (planUsable) {
        category.weight = 0;
        category.weightSource = 'plan';
      } else {
        category.weight = 1;
        category.weightSource = 'equal';
      }
    }
  }

  function summarize(rows) {
    const countedRows = rows.filter((row) => !row.excludeReason);
    const excludedRows = rows.filter((row) => row.excludeReason && row.excludeReason !== 'no score');
    const unscoredRows = rows.filter((row) => row.excludeReason === 'no score');
    const categoryMap = new Map();

    for (const row of rows) {
      if (!categoryMap.has(row.category)) {
        categoryMap.set(row.category, { name: row.category, earned: 0, possible: 0, counted: 0 });
      }
    }

    for (const row of countedRows) {
      const category = categoryMap.get(row.category);
      category.earned += row.numerator;
      category.possible += row.denominator;
      category.counted += 1;
    }

    const categories = Array.from(categoryMap.values());
    for (const category of categories) {
      category.percent = category.possible > 0 ? (category.earned / category.possible) * 100 : null;
    }
    resolveWeights(categories);

    const earned = categories.reduce((sum, category) => sum + category.earned, 0);
    const possible = categories.reduce((sum, category) => sum + category.possible, 0);
    const pointsMark = possible > 0 ? (earned / possible) * 100 : null;

    // PowerSchool category weighting: each category's mark is its pooled points, and the
    // weights are rescaled over the categories that have counted work.
    const weightedCategories = categories.filter((category) => category.percent != null && category.weight > 0);
    const totalWeight = weightedCategories.reduce((sum, category) => sum + category.weight, 0);
    const weightedMark = totalWeight > 0
      ? weightedCategories.reduce((sum, category) => sum + category.weight * category.percent, 0) / totalWeight
      : null;

    let method = calcMethod;
    if (method === 'auto') {
      method = weightedMark != null ? 'weighted' : 'points';
      // Prefer the method that reproduces the mark PowerSchool shows.
      if (
        powerSchoolMark != null &&
        weightedMark != null &&
        pointsMark != null &&
        roundMark(weightedMark) !== powerSchoolMark &&
        roundMark(pointsMark) === powerSchoolMark
      ) {
        method = 'points';
      }
    }

    const mark = method === 'weighted' ? weightedMark : pointsMark;
    const buckets = method === 'weighted'
      ? weightedCategories
      : [{ name: null, earned, possible, weight: 1, percent: pointsMark }];

    return {
      rows,
      countedRows,
      excludedRows,
      unscoredRows,
      categories,
      earned,
      possible,
      pointsMark,
      weightedMark,
      method,
      mark,
      nextMark: mark == null ? null : computeNextMarkNeed(mark, buckets),
    };
  }

  // Fewest extra points, all earned at full marks (k / k) in one bucket, that lift the
  // rounded mark by 1. A bucket is one category (category weighting) or every
  // assessment together (total points).
  function computeNextMarkNeed(mark, buckets) {
    const currentRounded = roundMark(mark);
    const target = currentRounded + 1;

    if (target > 100) {
      return { currentRounded, target: null, options: [] };
    }

    const goal = target - 0.5;
    const totalWeight = buckets.reduce((sum, bucket) => sum + bucket.weight, 0);
    const weightedSum = buckets.reduce((sum, bucket) => sum + bucket.weight * bucket.percent, 0);

    const options = buckets.map((bucket) => {
      const others = weightedSum - bucket.weight * bucket.percent;
      // Fraction of the bucket's points needed so the overall mark reaches `goal`.
      const needed = (goal * totalWeight - others) / (bucket.weight * 100);

      if (needed >= 1) {
        return { name: bucket.name, points: null };
      }

      const exact = Math.max((needed * bucket.possible - bucket.earned) / (1 - needed), 0);
      return { name: bucket.name, points: Math.ceil(exact * 100 - 1e-9) / 100 };
    });

    return { currentRounded, target, options };
  }

  function describeMethod(summary) {
    if (summary.method === 'points') {
      return 'Total points';
    }

    const sources = new Set(summary.categories.filter((category) => category.percent != null).map((category) => category.weightSource));
    const sourceText = Array.from(sources).map((source) => WEIGHT_SOURCE_LABELS[source]).join(' + ');
    return `Category weights (${sourceText || 'none'})`;
  }

  function describeNextMark(nextMark) {
    if (!nextMark) {
      return '';
    }

    if (nextMark.target == null) {
      return `Rounds to ${nextMark.currentRounded} (already the maximum)`;
    }

    // A category already at (or near) 100% cannot lift the mark; only list the ones that can.
    const reachable = nextMark.options.filter((option) => option.points != null);
    if (!reachable.length) {
      return `Rounds to ${nextMark.currentRounded} | ${nextMark.target} is not reachable with more full-mark work`;
    }

    const options = reachable.map((option) => {
      const amount = `+${formatNumber(option.points)} pts`;
      return option.name == null ? amount : `${amount} in ${option.name}`;
    });

    return `Rounds to ${nextMark.currentRounded} | To reach ${nextMark.target} at full marks: ${options.join(' or ')}`;
  }

  function describePowerSchoolCheck(summary) {
    if (powerSchoolMark == null || summary.mark == null) {
      return '';
    }

    if (roundMark(summary.mark) === powerSchoolMark) {
      return `PowerSchool shows ${powerSchoolMark}: matches`;
    }

    if (ignoreFinalGradeExclusion) {
      return `PowerSchool shows ${powerSchoolMark} (differs because final-grade exclusions are ignored)`;
    }

    return `WARNING: PowerSchool shows ${powerSchoolMark}; check the category weights or the calculation method`;
  }

  function buildReport(summary) {
    const lines = [];

    lines.push('PowerSchool Assessment Score Export');
    lines.push(`Total rows: ${summary.rows.length}`);
    lines.push(`Counted rows: ${summary.countedRows.length}`);
    lines.push(`Excluded from total: ${summary.excludedRows.length}`);
    lines.push(`Unscored rows: ${summary.unscoredRows.length}`);
    lines.push(`Calculation: ${describeMethod(summary)}`);
    lines.push(`Total earned / possible: ${formatNumber(summary.earned)} / ${formatNumber(summary.possible)}`);
    lines.push(summary.mark != null ? `Overall percentage: ${formatPercent12(summary.mark)}%` : 'Overall percentage: n/a');
    if (summary.mark != null) {
      lines.push(`Rounded mark: ${roundMark(summary.mark)}`);
    }
    if (powerSchoolMark != null) {
      lines.push(`PowerSchool In-Progress Mark: ${powerSchoolMark}`);
    }

    lines.push('');
    lines.push(['Category', 'Weight', 'Weight Source', 'Earned', 'Possible', 'Percent'].join('\t'));
    for (const category of summary.categories) {
      lines.push(
        [
          category.name,
          formatNumber(category.weight),
          WEIGHT_SOURCE_LABELS[category.weightSource],
          formatNumber(category.earned),
          formatNumber(category.possible),
          category.percent == null ? '' : formatNumber(category.percent),
        ]
          .map(escapeTsv)
          .join('\t')
      );
    }

    lines.push('');
    lines.push(['#', 'Due Date', 'Category', 'Assessment', 'Score', 'Numerator', 'Denominator', 'Percent', 'Counted', 'Flags'].join('\t'));

    for (const row of summary.rows) {
      lines.push(
        [
          row.rowNumber,
          row.dueDate,
          row.category,
          row.assessment,
          row.scoreText,
          row.numerator ?? '',
          row.denominator ?? '',
          row.percent == null ? '' : formatNumber(row.percent),
          row.excludeReason ? `No (${row.excludeReason})` : 'Yes',
          row.flags.join(', '),
        ]
          .map(escapeTsv)
          .join('\t')
      );
    }

    return lines.join('\n');
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${TOGGLE_ID} {
        vertical-align: middle;
      }

      #${MARK_ID} {
        margin: 6px 0 4px;
        padding-top: 6px;
        border-top: 1px solid #ccc;
        overflow-wrap: anywhere;
      }

      #${MARK_ID} .ps-assessment-score-export-mark-head {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 12px;
      }

      #${PANEL_ID} .ps-assessment-score-export-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin: 0 10px 10px;
      }

      #${PANEL_ID} .ps-assessment-score-export-actions button {
        margin: 0;
      }

      #${STATUS_ID}, #${PANEL_ID} label {
        display: block;
        margin: 0 10px 10px;
      }

      #${WEIGHTS_ID} {
        width: auto;
        margin: 0 10px 10px;
      }

      #${WEIGHTS_ID} input {
        width: 5em;
      }

      #${OUTPUT_ID} {
        display: block;
        width: calc(100% - 20px);
        margin: 0 10px 10px;
        box-sizing: border-box;
        resize: vertical;
        font-family: monospace;
      }

      #${PANEL_ID}[hidden], #${MARK_ID}[hidden] {
        display: none;
      }
    `;
    document.head.appendChild(style);
  }

  function readPowerSchoolMark(markCell) {
    const match = normalizeText(markCell.textContent).match(/\d+(?:\.\d+)?/);
    return match ? roundMark(Number(match[0])) : null;
  }

  function ensureUi() {
    if (document.getElementById(TOGGLE_ID)) {
      return true;
    }

    const courseTable = document.getElementById('coursetable');
    const markHeader = Array.from(courseTable?.querySelectorAll('thead th') || []).find((header) =>
      /^In-Progress Mark\b/i.test(normalizeText(header.textContent))
    );
    const markCell = markHeader && courseTable.querySelector('tbody tr')?.cells[markHeader.cellIndex];
    const planHeading = getPlanHeading();

    if (!markCell || !planHeading) {
      return false;
    }

    powerSchoolMark = readPowerSchoolMark(markCell);

    const mark = document.createElement('div');
    mark.id = MARK_ID;
    mark.hidden = true;
    mark.setAttribute('aria-live', 'polite');
    markCell.appendChild(mark);

    const panel = document.createElement('section');
    panel.id = PANEL_ID;
    panel.className = 'box-round';
    panel.hidden = true;
    panel.innerHTML = `
      <h2>Assessment Score Export</h2>
      <div class="ps-assessment-score-export-actions">
        <button id="${REFRESH_ID}" type="button">Refresh</button>
        <button id="${METHOD_ID}" type="button" title="Auto uses category weights unless total points matches the PowerSchool mark instead.">Method: Auto</button>
        <button id="${IGNORE_EXCLUSION_ID}" type="button" aria-pressed="false" title="Include assessments marked 'Assessment is not included in final grade' in totals.">Ignore final-grade exclusion: Off</button>
        <button id="${COPY_ID}" type="button">Copy</button>
      </div>
      <p id="${STATUS_ID}" role="status">Waiting for assessment table...</p>
      <table id="${WEIGHTS_ID}" class="grid">
        <caption>Category weights (relative; edit to override, saved for this course)</caption>
        <thead>
          <tr><th>Category</th><th>Weight</th><th>Source</th><th>Earned / Possible</th><th>Category %</th></tr>
        </thead>
        <tbody></tbody>
      </table>
      <div class="ps-assessment-score-export-actions">
        <button id="${RESET_WEIGHTS_ID}" type="button">Reset weights</button>
      </div>
      <label for="${OUTPUT_ID}">Text / TSV report</label>
      <textarea id="${OUTPUT_ID}" rows="10" readonly spellcheck="false"></textarea>
    `;

    const planSection = planHeading.parentElement.classList.contains('box-round') ? planHeading.parentElement : planHeading;
    planSection.before(panel);

    panel.querySelector(`#${REFRESH_ID}`).addEventListener('click', () => refreshReport());

    const methodButton = panel.querySelector(`#${METHOD_ID}`);
    methodButton.addEventListener('click', () => {
      calcMethod = METHODS[(METHODS.indexOf(calcMethod) + 1) % METHODS.length];
      methodButton.textContent = `Method: ${METHOD_LABELS[calcMethod]}`;
      refreshReport();
    });

    const ignoreExclusionButton = panel.querySelector(`#${IGNORE_EXCLUSION_ID}`);
    ignoreExclusionButton.addEventListener('click', () => {
      ignoreFinalGradeExclusion = !ignoreFinalGradeExclusion;
      ignoreExclusionButton.setAttribute('aria-pressed', String(ignoreFinalGradeExclusion));
      ignoreExclusionButton.textContent = `Ignore final-grade exclusion: ${ignoreFinalGradeExclusion ? 'On' : 'Off'}`;
      refreshReport();
    });

    panel.querySelector(`#${COPY_ID}`).addEventListener('click', () => copyCurrentReport());

    panel.querySelector(`#${RESET_WEIGHTS_ID}`).addEventListener('click', () => {
      saveCustomWeights(null);
      refreshReport();
    });

    panel.querySelector(`#${WEIGHTS_ID} tbody`).addEventListener('change', () => {
      const weights = {};
      panel.querySelectorAll(`#${WEIGHTS_ID} input`).forEach((input) => {
        const value = Number(input.value);
        if (input.value !== '' && Number.isFinite(value) && value >= 0) {
          weights[input.dataset.category] = value;
        }
      });
      saveCustomWeights(weights);
      refreshReport();
    });

    const toggle = document.createElement('button');
    toggle.id = TOGGLE_ID;
    toggle.type = 'button';
    toggle.textContent = 'Enable Plugin';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.setAttribute('aria-controls', `${MARK_ID} ${PANEL_ID}`);
    toggle.addEventListener('click', () => {
      pluginEnabled = !pluginEnabled;
      toggle.textContent = pluginEnabled ? 'Disable Plugin' : 'Enable Plugin';
      toggle.setAttribute('aria-pressed', String(pluginEnabled));
      mark.hidden = !pluginEnabled;
      panel.hidden = !pluginEnabled;

      if (pluginEnabled) {
        refreshReport();
      }
    });
    markHeader.appendChild(toggle);

    return true;
  }

  function setStatus(text) {
    const status = document.getElementById(STATUS_ID);
    if (status) {
      status.textContent = text;
    }
  }

  function setOutput(text) {
    const output = document.getElementById(OUTPUT_ID);
    if (output) {
      output.value = text;
    }
  }

  function renderWeights(categories) {
    const tbody = document.querySelector(`#${WEIGHTS_ID} tbody`);
    if (!tbody) {
      return;
    }

    tbody.replaceChildren(
      ...categories.map((category) => {
        const row = document.createElement('tr');
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.step = 'any';
        input.value = formatNumber(category.weight);
        input.dataset.category = category.name;
        input.setAttribute('aria-label', `Weight for ${category.name}`);

        const source = WEIGHT_SOURCE_LABELS[category.weightSource] + (category.planLabel ? `: ${category.planLabel}` : '');
        const cells = [
          category.name,
          input,
          source,
          `${formatNumber(category.earned)} / ${formatNumber(category.possible)}`,
          category.percent == null ? 'n/a' : `${formatNumber(category.percent)}%`,
        ];

        for (const content of cells) {
          const cell = document.createElement('td');
          cell.append(content);
          row.append(cell);
        }

        return row;
      })
    );
  }

  function refreshReport() {
    if (!pluginEnabled) {
      return;
    }

    const table = getTable();
    const rows = table ? extractRows(table) : [];
    const mark = document.getElementById(MARK_ID);

    if (!rows.length) {
      latestReport = '';
      setStatus('No assessment rows found yet.');
      setOutput('');
      renderWeights([]);
      mark.textContent = 'Calculated Mark: n/a (no assessment rows found).';
      return;
    }

    const summary = summarize(rows);
    latestReport = buildReport(summary);

    const percent = summary.mark != null ? `${formatPercent12(summary.mark)}%` : 'n/a';
    const checkText = describePowerSchoolCheck(summary);
    mark.innerHTML = `
      <div class="ps-assessment-score-export-mark-head">
        <strong>Calculated Mark: ${escapeHtml(percent)}</strong>
        <span>${escapeHtml(describeNextMark(summary.nextMark))}</span>
      </div>
      <div>Method: ${escapeHtml(describeMethod(summary))}${checkText ? ` | ${escapeHtml(checkText)}` : ''}</div>
      <div>Earned / Possible: ${formatNumber(summary.earned)} / ${formatNumber(summary.possible)}</div>
      <div>Counted: ${summary.countedRows.length} | Excluded: ${summary.excludedRows.length} | Unscored: ${summary.unscoredRows.length}</div>
      <div>Final-grade exclusions: ${ignoreFinalGradeExclusion ? 'ignored' : 'respected'}</div>
    `;

    renderWeights(summary.categories);

    const tableTotal = getTableTotalRows(table);
    const missingWarning = tableTotal != null && rows.length < tableTotal
      ? ` | WARNING: only ${rows.length} of ${tableTotal} rows were read; clear the Search box, set Display to All and click Refresh.`
      : '';

    setStatus(
      `Total: ${summary.rows.length} | Counted: ${summary.countedRows.length} | Excluded: ${summary.excludedRows.length} | Unscored: ${summary.unscoredRows.length}${missingWarning}`
    );
    setOutput(latestReport);

    console.log('[PowerSchool] Assessment export summary:', summary);
  }

  async function copyCurrentReport() {
    refreshReport();

    if (!latestReport) {
      setStatus('Nothing to copy yet.');
      return;
    }

    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(latestReport, { type: 'text', mimetype: 'text/plain' });
        setStatus('Report copied to clipboard.');
        return;
      }

      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(latestReport);
        setStatus('Report copied to clipboard.');
        return;
      }

      const temp = document.createElement('textarea');
      temp.value = latestReport;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
      setStatus('Report copied to clipboard.');
    } catch (error) {
      console.error('[PowerSchool] Copy failed:', error);
      setStatus('Copy failed. See console for details.');
    }
  }

  function boot() {
    injectStyle();

    if (ensureUi()) {
      return;
    }

    // The course table or plan may render late; wait for them instead of giving up.
    const observer = new MutationObserver(() => {
      if (ensureUi()) {
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 60000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => boot(), { once: true });
  } else {
    boot();
  }
})();
