# Work log dashboard

A Notion-embeddable dashboard that charts the **Work Log** database: how your logged time splits by Stage, Category or Type for a day, week, month or quarter. It only reads; it never changes an entry.

| File | Where it runs | Role |
|---|---|---|
| `index.html`, `style.css`, `app.js` | GitHub Pages, embedded in Notion | The dashboard |
| `worker.js` (in the work log widget folder) | Cloudflare Workers | Same Worker as the work log widget, now with a read-only `GET /logs` route |

## Setup

1. **Worker.** Paste the updated `worker.js` into Cloudflare, put your database IDs, `WORK_LOG_DB` and your Tasks line back, and Deploy. No new secrets or variables.
2. **Publish.** In your `Work-Log` GitHub repo, make a folder named `dashboard` and put `index.html`, `style.css` and `app.js` in it. Because it lives on the same `alexisweber.github.io` origin, `ALLOWED_ORIGIN` doesn't change.
3. **Embed.** In Notion, `/embed` and paste (same `api` and `key` as the work log widget):

   ```
   https://alexisweber.github.io/Work-Log/dashboard/#api=<your worker url>&key=<your WIDGET_KEY>
   ```

   Add `&theme=dark` or `&theme=light` to set the starting theme.

## What it shows

Durations are **Stop − Start** for each entry (the same as the Duration formula). Entries without a Stop time are left out. An entry counts toward the day its Start falls on, in your browser's time zone.

**Side panel** (collapsible with the arrow): Daily, Weekly, Monthly, Quarterly.

**Header toggles:**
- **Circle / rectangle:** pie chart (default) or stacked bars.
- **Clock / %:** minutes or percent. Disabled for the pie, which shows both.
- **Cat · Type · Stage** (three dots, one always filled): color by Category (default), Type or Stage. Arrow keys move between them. An entry with no Type (Support, Participation) appears under its Category in Type view; an empty property counts as **NA** (light gray).

**Period heading:** the arrows step back and forward one unit; clicking the heading jumps back to the current period. The keyboard ← → keys do the same.

### Pie (circle)

| View | One slice per group for | Heading |
|---|---|---|
| Daily | that day | Monday, Dec. 14 2026 |
| Weekly | Monday–Sunday | 12/14/26-12/18/26 |
| Monthly | that month | December, 2026 |
| Quarterly | that quarter | Q4, 2026 |

Each slice is labeled outside on a leader line. Inside, it shows its minutes and its share of the period's logged time. Slices too thin for text carry their numbers in the outside label. A period with no logs shows a gray pie titled **No Logs**. In a narrow embed (under ~520 px) the outside labels move into a legend above the pie, with the numbers.

### Stacked bars (rectangle)

| View | Bars | Heading / arrows |
|---|---|---|
| Daily | Monday–Friday of one week (Saturday/Sunday added when you logged then) | that week |
| Weekly | Week1, Week2, … of one month, each with its Mon–Fri dates | that month |
| Monthly | January–December | that year |
| Quarterly | Q1–Q4 | that year |

- **Daily, clock:** the y axis is time of day, from the week's earliest Start to its latest Stop (earliest at the top). Each entry is drawn from its Start to its Stop. Back-to-back entries of the same group merge into one block, and gaps stay empty. Hover shows the entry name(s), the group, the minutes and the times.
- **Daily, %:** each day is 0–100%, stacked by group. Hover shows the group and its percent.
- **Weekly / Monthly / Quarterly:** clock = minutes on a 0–max scale shared across the bars, % = 0–100% per bar. Hover shows the group and its minutes or percent.
- The total minutes logged sits above every bar. Bars with no logs (an empty week, months not reached yet) are gray shadows; a quarter in progress shows only what's been logged so far.
- **Table** under the chart lists the same numbers, for exact values.

### Colors

| Color | Stage | Category | Type |
|---|---|---|---|
| Red | Planning | | |
| Orange | Execution | | Data Management |
| Yellow | Assessment | | Optimization, Troubleshoot |
| Green | Finalize | Dissemination | Figures, Slides, Writing, Speech |
| Blue | | Experiment | Sample Selection, Sectioning, Co-embedding, Imaging, FACS, Spatial Sequencing, scRNA-seq |
| Purple | | Analysis | Pipeline Dev, QC, Data Integration, Spatial Data Preparation, scRNA-seq Data Preparation, Cell-Type Annotation, DE, Multi-Modal Integration, Modeling |
| Pink | | Support | |
| Gray | NA (light) | Participation | Meeting |

When several Types share a color, each gets its own shade of it (darkest first, in the order above) so neighbors in a stack can be told apart. The exact colors are tuned so similar pairs (blue/purple, red/orange) stay distinguishable, including for color-blind readers; orange next to yellow in Stage is the one pair that stays close for some color-blind readers, so the labels, hover box and table name them. The lists live in `GROUPINGS` in `app.js` and the colors in the `--c-*` tokens at the top of `style.css`.

## Notes

- **Weeks** run Monday–Sunday. Weekly bars start with the first week that has a weekday in the month, so a month starting on a weekend doesn't open with the previous month's week. A week that spans two months appears in both.
- **Limits:** the Worker returns up to 5,000 entries per request (a year of Monthly/Quarterly bars).
- **Names not in the lists** (a new option added in Notion) show in gray until you add them to `GROUPINGS` in `app.js`. "Spatial-Sequencing" with a hyphen counts as Spatial Sequencing.
- **"The Worker has no /logs route yet"** means Cloudflare still runs the older `worker.js`.
