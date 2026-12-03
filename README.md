
# PowerSchool Assessment Score Export

A Tampermonkey userscript that extracts assignment scores from the PowerSchool **Details by Assessment** page, recalculates the In-Progress Mark, and creates a copyable text/TSV report.

> This project is not affiliated with, endorsed by, or sponsored by PowerSchool.

## Features

- Adds an **Enable Plugin** button beside **In-Progress Mark**
- Shows a detailed calculated mark below the original mark and embeds export controls above **Assessment and Evaluation Plan**, using the page's native styles
- Calculates the mark the way PowerSchool does: each category's percentage is its earned / possible points, and categories are combined using the weights in the teacher's **Assessment and Evaluation Plan** (for example `Geometry: 30%`), rescaled over the categories that have marked work
- Checks the result against the **In-Progress Mark** PowerSchool shows and warns when the rounded mark does not match
- Shows the rounded mark and the fewest extra points, all scored at full marks, needed to raise it by 1 (per category when the mark is weighted)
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
2. Click **Enable Plugin** beside **In-Progress Mark**.
3. Under PowerSchool's mark you get a short summary: the calculated mark, whether it matches PowerSchool, and the points needed for the next whole mark. Hover over the mark for full precision.
4. The **Assessment Score Export** section above **Assessment and Evaluation Plan** has the details:
   - A summary row: calculated mark, PowerSchool's mark, points needed for the next mark, and how many assessments count.
   - **Refresh** and **Copy report**.
   - **Method**: **Auto**, **Category weights**, or **Total points**. **Auto** uses category weights unless only total points reproduces PowerSchool's mark.
   - **Count assessments excluded from the final grade**: includes assessments marked "Assessment is not included in final grade". The mark will then differ from PowerSchool's on purpose.
   - The category table: weight, points, percentage, and points needed in each category to reach the next mark.
   - **Text / TSV report**, collapsed by default.
5. If the mark does not match PowerSchool, check the category weights:
   - Weights are read from lines such as `Linear Programming: 20%` or `Module 1: Components and Concepts (45%)` in the Evaluation Plan and matched to categories by name. The tag next to each weight says where it came from (`plan`, `equal`, or `custom`).
   - If a category with marked work has no matching plan line, every category gets an equal weight.
   - Edit a weight to override it. Edited weights are saved in the browser for that course; **Reset weights** goes back to the plan.

Click **Disable Plugin** to hide the calculated mark and export section. The layout adapts to narrow screens; the category table scrolls sideways when it does not fit.

### What counts

| Row | Counted |
|---|---|
| Has a numeric score such as `9.5/10` | Yes |
| Exempt or Absent flag | No |
| "Assessment is not included in final grade" | No, unless **Count assessments excluded from the final grade** is checked |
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
