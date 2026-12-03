
# PowerSchool Assessment Score Export

A Tampermonkey userscript that extracts assignment scores from the PowerSchool **Details by Assessment** page, recalculates the In-Progress Mark, and creates a copyable text/TSV report.

> This project is not affiliated with, endorsed by, or sponsored by PowerSchool.

## Features

- Adds an **Enable Plugin** button beside **In-Progress Mark**
- Shows a detailed calculated mark below the original mark and embeds export controls above **Assessment and Evaluation Plan**, using the page's native styles
- Calculates the mark the way PowerSchool does: each category's percentage is its earned / possible points, and categories are combined using the weights in the teacher's **Assessment and Evaluation Plan** (for example `Geometry: 30%`), rescaled over the categories that have marked work
- Checks the result against the **In-Progress Mark** PowerSchool shows and warns when the rounded mark does not match
- Shows, beside **Calculated Mark**, the rounded mark and the fewest extra points, all scored at full marks, needed to raise it by 1 (per category when the mark is weighted)
- Counts every assessment: automatically shows **All** records per page and ignores the Search box and column filters
- Leaves out exempt ("Student is exempt from this assessment"), absent, and unscored assessments
- Toggles whether assessments marked "Assessment is not included in final grade" count in totals
- Calculates each assessment's own percentage (0–100) in a separate column
- Copies a spreadsheet-friendly TSV report to the clipboard

## Supported Page

```text
https://sishrsb.ednet.ns.ca/guardian/viewbyassessment.html*
```

## Installation

1. Install Tampermonkey.
2. Open this link:

```text
https://github.com/Eric-1029/Powerschool_score_exporter/raw/refs/heads/main/powerschool_score_exporter.user.js
```

3. Click **Install** in Tampermonkey.

## Usage

1. Open the supported PowerSchool assessment page.
2. Click **Enable Plugin** beside **In-Progress Mark**. The calculated mark appears below the original mark; the export section appears above **Assessment and Evaluation Plan**.
3. Check the **Method** line under the mark. `PowerSchool shows NN: matches` means the calculation reproduces PowerSchool's mark.
4. If it shows a warning, review the **Category weights** table in the export section:
   - Weights are read from lines such as `Linear Programming: 20%` or `Module 1: Components and Concepts (45%)` in the Evaluation Plan and matched to categories by name.
   - If a category with marked work has no matching plan line, every category gets an equal weight.
   - Edit a weight to override it. Edited weights are saved in the browser for that course; **Reset weights** goes back to the plan.
5. **Method** cycles between **Auto**, **Category weights**, and **Total points**. **Auto** uses category weights unless only total points reproduces PowerSchool's mark.
6. Optionally click **Ignore final-grade exclusion: Off** to include assessments marked "Assessment is not included in final grade". The mark will then differ from PowerSchool's on purpose.
7. Click **Refresh** after the page changes, and **Copy** to copy the report into Google Sheets, Excel, or another spreadsheet app.

Click **Disable Plugin** to hide the calculated mark and export section.

### What counts

| Row | Counted |
|---|---|
| Has a numeric score such as `9.5/10` | Yes |
| Exempt or Absent flag | No |
| "Assessment is not included in final grade" | No, unless **Ignore final-grade exclusion** is On |
| No numeric score (for example `mark not entered`, or only a Collected flag) | No |

## Output

The copied report starts with the row counts, the calculation method, the overall percentage, the rounded mark, and PowerSchool's In-Progress Mark. Then it lists each category:

```text
Category	Weight	Weight Source	Earned	Possible	Percent
```

and each assessment:

```text
#	Due Date	Category	Assessment	Score	Numerator	Denominator	Percent	Counted	Flags
```

- `Percent` is that assessment's own score (`Numerator / Denominator × 100`, rounded to 2 decimals), blank when there is no numeric score or the denominator is 0.
- `Counted` is `Yes`, or `No` with the reason (`exempt`, `absent`, `not in final grade`, `no score`).
- `Flags` lists the PowerSchool status icons shown on the row (Collected, Late, Missing, and so on).

## License

MIT License
