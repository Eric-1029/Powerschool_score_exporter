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
  const STATS_ID = 'ps-assessment-score-export-stats';
  const REACH_HEAD_ID = 'ps-assessment-score-export-reach-head';
  const TOGGLE_ID = 'ps-assessment-score-export-toggle';
  const MARK_ID = 'ps-assessment-score-export-mark';
  const WEIGHTS_STORAGE_PREFIX = 'ps-assessment-score-export:weights:';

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

  // How the calculated mark compares with the In-Progress Mark PowerSchool shows.
  function getMarkCheck(summary) {
    if (powerSchoolMark == null || summary.mark == null) {
      return null;
    }

    if (roundMark(summary.mark) === powerSchoolMark) {
      return { state: 'ok', cell: 'Matches PowerSchool', panel: 'Matches the calculation' };
    }

    if (ignoreFinalGradeExclusion) {
      return {
        state: 'info',
        cell: `PowerSchool shows ${powerSchoolMark}`,
        panel: 'Differs because excluded assessments are counted',
      };
    }

    return {
      state: 'warn',
      cell: `PowerSchool shows ${powerSchoolMark}`,
      panel: 'Does not match; check the weights or method',
    };
  }

  // The cheapest way to reach the next whole mark, or null when there is none.
  function getBestOption(nextMark) {
    const reachable = (nextMark?.options || []).filter((option) => option.points != null);
    return reachable.sort((a, b) => a.points - b.points)[0] || null;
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

    // Colours and sizes follow the page: Arial 14px, #444 text, #ccc rules, the
    // page's own buttons and grid tables. Hierarchy comes from size and ink vs grey.
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${TOGGLE_ID} {
        margin-left: 6px;
        padding: 1px 6px;
        font-size: 12px;
        vertical-align: middle;
      }

      #${MARK_ID}, #${PANEL_ID} {
        --pse-ink: #222;
        --pse-muted: #767676;
        --pse-line: #ccc;
        --pse-warn: #a94400;
        font-variant-numeric: tabular-nums;
      }

      #${MARK_ID} {
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid var(--pse-line);
        line-height: 1.35;
        overflow-wrap: anywhere;
      }

      #${MARK_ID} .pse-big {
        margin-right: 6px;
        font-size: 20px;
        font-weight: 700;
        color: var(--pse-ink);
      }

      #${MARK_ID} .pse-line {
        margin-top: 2px;
        font-size: 12px;
        color: var(--pse-muted);
      }

      #${MARK_ID} .pse-line strong {
        font-size: 13px;
        color: var(--pse-ink);
      }

      #${MARK_ID} .pse-muted, #${PANEL_ID} .pse-muted {
        font-size: 12px;
        color: var(--pse-muted);
      }

      #${PANEL_ID} .pse-body {
        padding: 4px 10px 10px;
      }

      #${PANEL_ID} .pse-stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
        gap: 12px 16px;
        margin: 6px 0 12px;
      }

      #${PANEL_ID} .pse-stat-label, #${PANEL_ID} .pse-stat-note {
        font-size: 12px;
        line-height: 1.4;
        color: var(--pse-muted);
      }

      #${PANEL_ID} .pse-stat-value {
        font-size: 22px;
        font-weight: 700;
        line-height: 1.25;
        color: var(--pse-ink);
      }

      #${PANEL_ID} .pse-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 16px;
        padding: 8px 0;
        border-top: 1px solid var(--pse-line);
        border-bottom: 1px solid var(--pse-line);
      }

      #${PANEL_ID} .pse-toolbar button {
        margin: 0;
      }

      #${PANEL_ID} .pse-toolbar label.pse-field {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        width: auto;
        margin: 0;
        padding: 0;
        font-size: 13px;
        font-weight: 400;
      }

      #${PANEL_ID} .pse-field input {
        margin: 0;
      }

      #${PANEL_ID} .pse-status {
        margin: 8px 0;
        font-size: 12px;
        color: var(--pse-muted);
      }

      #${PANEL_ID} .pse-table-wrap {
        overflow-x: auto;
      }

      #${PANEL_ID} table.pse-weights {
        width: auto;
        margin: 0;
      }

      #${PANEL_ID} .pse-weights th {
        text-align: left;
      }

      #${PANEL_ID} .pse-weights th, #${PANEL_ID} .pse-weights td {
        white-space: nowrap;
      }

      #${PANEL_ID} .pse-weights th:first-child, #${PANEL_ID} .pse-weights td:first-child {
        min-width: 8em;
        white-space: normal;
      }

      #${PANEL_ID} .pse-weights th.pse-num, #${PANEL_ID} .pse-weights td.pse-num {
        text-align: right;
      }

      #${PANEL_ID} .pse-weights input {
        width: 4.5em;
      }

      #${PANEL_ID} .pse-weights tr.pse-inactive td {
        color: var(--pse-muted);
      }

      #${PANEL_ID} .pse-weights tfoot td {
        font-weight: 700;
        color: var(--pse-ink);
      }

      #${PANEL_ID} .pse-tag {
        margin-left: 6px;
        font-size: 12px;
        color: var(--pse-muted);
      }

      #${PANEL_ID} .pse-note {
        margin: 6px 0 10px;
        font-size: 12px;
        color: var(--pse-muted);
      }

      #${PANEL_ID} button.pse-link {
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: #0066a5;
        font: inherit;
        text-decoration: underline;
        cursor: pointer;
      }

      #${PANEL_ID} details summary {
        font-size: 13px;
        color: var(--pse-ink);
        cursor: pointer;
      }

      #${OUTPUT_ID} {
        display: block;
        width: 100%;
        margin-top: 6px;
        box-sizing: border-box;
        resize: vertical;
        font-family: monospace;
        font-size: 12px;
      }

      /* Last, so warnings win over the grey text styles above. */
      #${MARK_ID} .pse-warn, #${PANEL_ID} .pse-warn {
        color: var(--pse-warn);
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

  // Small DOM builder: page data only ever goes in as text, never as HTML.
  function el(tag, props, ...children) {
    const node = document.createElement(tag);

    for (const [key, value] of Object.entries(props || {})) {
      if (value == null) {
        continue;
      }

      if (key === 'className') {
        node.className = value;
      } else {
        node.setAttribute(key, value);
      }
    }

    node.append(...children.filter((child) => child != null));
    return node;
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
      <div class="pse-body">
        <div id="${STATS_ID}" class="pse-stats"></div>
        <div class="pse-toolbar">
          <button id="${REFRESH_ID}" type="button">Refresh</button>
          <button id="${COPY_ID}" type="button">Copy report</button>
          <label class="pse-field">Method
            <select id="${METHOD_ID}">
              <option value="auto">Auto</option>
              <option value="weighted">Category weights</option>
              <option value="points">Total points</option>
            </select>
          </label>
          <label class="pse-field" title="Assessments marked 'Assessment is not included in final grade'. PowerSchool does not count them.">
            <input id="${IGNORE_EXCLUSION_ID}" type="checkbox">
            Count assessments excluded from the final grade
          </label>
        </div>
        <p id="${STATUS_ID}" class="pse-status" role="status"></p>
        <div class="pse-table-wrap">
          <table id="${WEIGHTS_ID}" class="grid pse-weights">
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">Weight</th>
                <th scope="col" class="pse-num">Points</th>
                <th scope="col" class="pse-num">%</th>
                <th scope="col" class="pse-num" id="${REACH_HEAD_ID}">To reach next</th>
              </tr>
            </thead>
            <tbody></tbody>
            <tfoot></tfoot>
          </table>
        </div>
        <p class="pse-note">
          Weights are relative and come from the Assessment and Evaluation Plan. Edits are saved for this course.
          <button id="${RESET_WEIGHTS_ID}" type="button" class="pse-link">Reset weights</button>
        </p>
        <details>
          <summary>Text / TSV report</summary>
          <textarea id="${OUTPUT_ID}" rows="12" readonly spellcheck="false" aria-label="Text / TSV report"></textarea>
        </details>
      </div>
    `;

    const planSection = planHeading.parentElement.classList.contains('box-round') ? planHeading.parentElement : planHeading;
    planSection.before(panel);

    panel.querySelector(`#${REFRESH_ID}`).addEventListener('click', () => refreshReport());
    panel.querySelector(`#${COPY_ID}`).addEventListener('click', () => copyCurrentReport());

    panel.querySelector(`#${METHOD_ID}`).addEventListener('change', (event) => {
      calcMethod = event.target.value;
      refreshReport();
    });

    panel.querySelector(`#${IGNORE_EXCLUSION_ID}`).addEventListener('change', (event) => {
      ignoreFinalGradeExclusion = event.target.checked;
      refreshReport();
    });

    panel.querySelector(`#${RESET_WEIGHTS_ID}`).addEventListener('click', () => {
      saveCustomWeights(null);
      refreshReport();
    });

    panel.querySelector(`#${WEIGHTS_ID} tbody`).addEventListener('change', () => {
      const weights = {};
      panel.querySelectorAll(`#${WEIGHTS_ID} tbody input`).forEach((input) => {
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

  function setStatus(text, isWarning = false) {
    const status = document.getElementById(STATUS_ID);
    if (status) {
      status.textContent = text;
      status.classList.toggle('pse-warn', isWarning);
    }
  }

  function setOutput(text) {
    const output = document.getElementById(OUTPUT_ID);
    if (output) {
      output.value = text;
    }
  }

  function formatMarkPercent(value) {
    return `${Number(value).toFixed(2)}%`;
  }

  // Compact summary under PowerSchool's own mark: value, check, next step.
  function renderMark(summary) {
    const mark = document.getElementById(MARK_ID);

    if (!summary || summary.mark == null) {
      mark.replaceChildren(el('span', { className: 'pse-muted' }, 'Calculated mark: n/a'));
      return;
    }

    const check = getMarkCheck(summary);
    const nextMark = summary.nextMark;
    const best = getBestOption(nextMark);
    const lines = [
      el(
        'div',
        {},
        el('span', { className: 'pse-big', title: `Calculated mark: ${formatPercent12(summary.mark)}%` }, formatMarkPercent(summary.mark)),
        el('span', { className: 'pse-muted' }, `rounds to ${roundMark(summary.mark)}`)
      ),
    ];

    if (check) {
      lines.push(el('div', { className: check.state === 'warn' ? 'pse-line pse-warn' : 'pse-line' }, check.cell));
    }

    if (nextMark && nextMark.target == null) {
      lines.push(el('div', { className: 'pse-line' }, 'Already at the maximum'));
    } else if (best) {
      lines.push(
        el(
          'div',
          { className: 'pse-line', title: best.name ? `In ${best.name}, all at full marks` : 'All at full marks' },
          el('strong', {}, `+${formatNumber(best.points)} pts`),
          ` to reach ${nextMark.target}`
        )
      );
    }

    mark.replaceChildren(...lines);
  }

  function renderStats(summary) {
    const stats = document.getElementById(STATS_ID);
    if (!stats) {
      return;
    }

    if (!summary) {
      stats.replaceChildren();
      return;
    }

    const stat = (label, value, note, noteClass) =>
      el(
        'div',
        {},
        el('div', { className: 'pse-stat-label' }, label),
        el('div', { className: 'pse-stat-value' }, value),
        note ? el('div', { className: `pse-stat-note${noteClass ? ` ${noteClass}` : ''}` }, note) : null
      );

    const check = getMarkCheck(summary);
    const nextMark = summary.nextMark;
    const best = getBestOption(nextMark);
    const methodText = summary.method === 'weighted' ? 'category weights' : 'total points';

    let nextStat;
    if (!nextMark) {
      nextStat = stat('Next mark', '\u2014');
    } else if (nextMark.target == null) {
      nextStat = stat('Next mark', '\u2014', 'Already at 100');
    } else if (!best) {
      nextStat = stat(`To reach ${nextMark.target}`, '\u2014', 'Not reachable with more work');
    } else {
      nextStat = stat(`To reach ${nextMark.target}`, `+${formatNumber(best.points)} pts`, best.name ? `in ${best.name}, at full marks` : 'at full marks');
    }

    stats.replaceChildren(
      stat(
        'Calculated mark',
        summary.mark == null ? 'n/a' : formatMarkPercent(summary.mark),
        summary.mark == null ? methodText : `Rounds to ${roundMark(summary.mark)} \u00b7 ${methodText}`
      ),
      stat('PowerSchool', powerSchoolMark == null ? '\u2014' : String(powerSchoolMark), check ? check.panel : 'Mark not shown', check?.state === 'warn' ? 'pse-warn' : null),
      nextStat,
      stat(
        'Assessments',
        `${summary.countedRows.length} counted`,
        `${summary.excludedRows.length} excluded \u00b7 ${summary.unscoredRows.length} unscored`
      )
    );
  }

  function renderWeights(summary) {
    const table = document.getElementById(WEIGHTS_ID);
    if (!table) {
      return;
    }

    const tbody = table.querySelector('tbody');
    const tfoot = table.querySelector('tfoot');

    if (!summary) {
      tbody.replaceChildren();
      tfoot.replaceChildren();
      return;
    }

    const nextMark = summary.nextMark;
    const reachHead = document.getElementById(REACH_HEAD_ID);
    reachHead.textContent = nextMark?.target != null ? `To reach ${nextMark.target}` : 'To reach next';

    const optionFor = (name) => nextMark?.options.find((option) => option.name === name);
    const formatOption = (option) => (option && option.points != null ? `+${formatNumber(option.points)}` : '\u2014');
    const num = (text) => el('td', { className: 'pse-num' }, text);

    tbody.replaceChildren(
      ...summary.categories.map((category) => {
        const input = el('input', {
          type: 'number',
          min: '0',
          step: 'any',
          value: formatNumber(category.weight),
          'data-category': category.name,
          'aria-label': `Weight for ${category.name}`,
        });
        const tag = el(
          'span',
          { className: 'pse-tag', title: category.planLabel ? `Evaluation Plan: ${category.planLabel}` : null },
          category.weightSource
        );

        return el(
          'tr',
          { className: category.percent == null ? 'pse-inactive' : null },
          el('td', {}, category.name),
          el('td', {}, input, tag),
          num(category.possible > 0 ? `${formatNumber(category.earned)} / ${formatNumber(category.possible)}` : '\u2014'),
          num(category.percent == null ? '\u2014' : `${formatNumber(category.percent)}%`),
          num(summary.method === 'weighted' ? formatOption(optionFor(category.name)) : '\u2014')
        );
      })
    );

    tfoot.replaceChildren(
      el(
        'tr',
        {},
        el('td', {}, 'Total'),
        el('td', {}, ''),
        num(`${formatNumber(summary.earned)} / ${formatNumber(summary.possible)}`),
        num(summary.mark == null ? '\u2014' : formatMarkPercent(summary.mark)),
        num(summary.method === 'points' ? formatOption(optionFor(null)) : '')
      )
    );
  }

  function refreshReport() {
    if (!pluginEnabled) {
      return;
    }

    const table = getTable();
    const rows = table ? extractRows(table) : [];

    if (!rows.length) {
      latestReport = '';
      setOutput('');
      renderMark(null);
      renderStats(null);
      renderWeights(null);
      setStatus('No assessment rows found yet.');
      return;
    }

    const summary = summarize(rows);
    latestReport = buildReport(summary);

    renderMark(summary);
    renderStats(summary);
    renderWeights(summary);
    setOutput(latestReport);

    const tableTotal = getTableTotalRows(table);
    if (tableTotal != null && rows.length < tableTotal) {
      setStatus(`Only ${rows.length} of ${tableTotal} assessments were read. Clear the Search box, set Display to All and click Refresh.`, true);
    } else {
      setStatus(`${rows.length} assessments read. Hover over the mark for full precision.`);
    }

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
