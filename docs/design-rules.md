# Design rules

Rules for furnishing a room well, gathered from published design guidance (M7b in `PLAN.md`). They replace most hand rating: each rule becomes a line in the layout prompt, a scorer feature, or an item in the AI judge's rubric.

Every rule is in our own words, with its numbers in meters, and cites where it comes from. Sources are design magazines and furniture retailers, not codes, and they often disagree by a few centimeters: a rule gives the range most of them share. Drop or change any rule you disagree with; ids stay stable so code and ratings can refer to them.

**Kind** says where a rule goes:

- `what`: which pieces a room gets, and their sizes. Goes in `layout-intent.v2`.
- `where`: where pieces stand, measurable from the layout. Goes in the scorer.
- `hard`: a validity rule for `validateLayout`. Only added with Ivan's OK.
- `taste`: judgement no simple measure captures. Goes in the judge's rubric only.

**Support:** ●●● most sources agree, ●● several do, ● one or two, or sources split.

## General (every furnished room)

| Id | Rule | Kind | Support |
|---|---|---|---|
| G-01 | A main path through a room (door to door, or door to the room's middle) is 0.9 m wide; a path only one person uses can narrow to 0.6 m, never below 0.45 m. | `where` | ●●● [1][2][5] |
| G-02 | Nothing stands in a door's swing, and tall pieces keep clear of the 0.6 m in front of a door. | `hard` | ●●● [2][5] |
| G-03 | Storage you open (wardrobes, dressers, shelving, TV units) has 0.6–0.9 m free in front of it. | `hard` | ●●● [5][6] |
| G-04 | Furniture covers well under half the floor; in a small room, choose fewer and smaller pieces rather than crowd it. | `what` | ●●● [7][8] |
| G-05 | Windows stay unblocked: nothing taller than the sill right in front of one. | `where` | ●● [9][16] |
| G-06 | One piece is the focal point (a TV, a bed, a table) and the rest is arranged around it, not spread evenly along every wall. | `taste` | ●● [7][10] |
| G-07 | Not everything is pushed against the walls; pulling a seating group in from the walls is often better than a ring around the room. | `taste` | ●● [8][14] |
| G-08 | Pieces in a room match in scale: a small table doesn't stand beside a huge sofa, and a big bed doesn't fill a small room. | `what` | ●● [3][4] |

## Living rooms

| Id | Rule | Kind | Support |
|---|---|---|---|
| LR-01 | The coffee table stands 0.35–0.45 m from the sofa's front: near enough to reach, far enough for legs. Go to 0.5 m in a big room. | `where` | ●●● [3][4][11] |
| LR-02 | The coffee table is about half to two-thirds the length of the sofa, and roughly level with the seat height. | `what` | ●● [3][4] |
| LR-03 | Seats in one group are close enough to talk: about 0.9 m apart at least, and no more than about 2.5 m between where heads rest. | `where` | ●● [12][13] |
| LR-04 | Seating faces in toward the group: armchairs face the sofa or the coffee table, square to the sofa or across from it. | `where` | ●●● [10][12] |
| LR-05 | The rug anchors the seating: at least the front legs of the sofa and chairs are on it. A rug floating alone in front of the sofa reads too small. | `where` | ●●● [15][17][18] |
| LR-06 | Rug size follows the seating: about 1.6 × 2.3 m for a small sofa and chair, 2.4 × 3 m for a sofa and two chairs. It reaches 15–30 cm past the seating's front edge. | `what` | ●● [17][18] |
| LR-07 | The sofa's back isn't the first thing you see from the main door; if it must face away, it's a deliberate divider, not just backed into the entry. | `where` | ●● [19][20] |
| LR-08 | The sofa sits square to the TV, roughly centered on it, about 1.5–2.5 times the screen's diagonal away (2.2–4 m for common sizes). | `where` | ●●● [21][22] |
| LR-09 | Each seat has a surface within reach (a coffee table or side table), and the sitting area has a lamp. | `what` | ●● [4][23] |
| LR-10 | A side table is level with the sofa's arm, within about 5 cm, and stands 5–10 cm away from it. | `taste` | ●● [23] |
| LR-11 | The middle of the room, if it's the path between doors, isn't blocked by the coffee table. | `where` | ●● [3][2] |
| LR-12 | In a living room over about 20 m², two armchairs (a pair across the coffee table, or one with a floor lamp by a window) fill the room better than one. | `what` | ● [12][13] |

## Bedrooms

| Id | Rule | Kind | Support |
|---|---|---|---|
| BR-01 | A bed has 0.6 m free along each long side you get in from (both sides for a double) and at its foot; 0.45 m is the least in a narrow room. | `hard` | ●●● [5][6] |
| BR-02 | The bed's head is against a solid wall, not under a window. | `where` | ●●● [24][25] |
| BR-03 | From the bed you can see the door, but the bed isn't directly in line with it. | `where` | ●● [24][25] |
| BR-04 | Nightstands sit right beside the bed's head, 0–5 cm from it, with their tops within about 10 cm of the mattress top. | `where` | ●●● [5][6] |
| BR-05 | A dresser has about 0.9 m free in front to open its drawers and stand. | `hard` | ●● [5][6] |
| BR-06 | A double bed (1.4 m or wider) needs a room at least about 3 m across; a single bed otherwise. | `what` | ●● [5][26] |

## Dining areas

| Id | Rule | Kind | Support |
|---|---|---|---|
| DN-01 | A dining table has 0.75–0.9 m from its edge to a wall or other furniture where chairs pull out; 1.1–1.2 m where people walk behind seated diners. | `where` | ●●● [27][28] |
| DN-02 | The table fits the space and the people: about 0.6 m of edge per seat. | `what` | ●● [27] |
| DN-03 | Chairs are spaced evenly around the table and tucked in, facing the table. | `where` | ●● [27] |

## Desks and dens

| Id | Rule | Kind | Support |
|---|---|---|---|
| OF-01 | A desk stands side-on to a window, so daylight falls across it: not with the window behind the screen, nor straight behind the person. | `where` | ●● [29][30] |
| OF-02 | A desk has 0.75–0.9 m free behind it for its chair. | `hard` | ●●● [6][29] |
| OF-03 | A desk gets a task lamp when the room has no other light near it. | `what` | ● [29] |

## Studios

| Id | Rule | Kind | Support |
|---|---|---|---|
| ST-01 | A studio is zoned: sleeping, sitting and eating each get their own area, and a rug or the back of a sofa can mark one off. | `taste` | ●● [7][8] |
| ST-02 | The bed is in the corner farthest from the front door, out of the path in. | `where` | ●● [24] |
| ST-03 | Zones in an open space are about 1.2 m apart, so each reads as its own. | `where` | ● [2] |

## Audit against today's code

What Roomie does today for each rule, from `packages/geometry` (`score.ts`, `validate.ts`, `zones.ts`) and `apps/api/src/prompts/layout-intent.v1.md`.

| Id | Today | Status |
|---|---|---|
| G-01 | `blocks_path` checks a 0.75 m path from each door (M4). Nothing scores 0.9 m on main paths. | Partly: the hard rule is there, the softer 0.9 m isn't |
| G-02 | Door swings and 0.6 m in front are kept clear by the validator. | Covered |
| G-03 | `USE_ZONES`: 0.6 m in front of wardrobes, dressers, shelving and TV units. | Covered at the low end |
| G-04 | The prompt asks for under a third of the floor. | Covered |
| G-05 | `windows` feature: 0.4 m in front of each window, under the sill. | Covered |
| G-06, G-07 | `focal` scores seats turned to the TV or coffee table; `spread` keeps weight central. | Partly; the rest goes to the judge |
| G-08 | Not mentioned. | Missing, into v2 |
| LR-01 | `in_front_of` (`normal`) scores a 0.35–0.5 m gap, when the intent states it. | Covered when the relation's there |
| LR-02 | Not mentioned. | Missing, into v2 |
| LR-03 | `ARMCHAIR_REACH.group` is 0.9–1.9 m from the coffee table, armchairs only. No check of the whole group's span. | **Missing: new feature `conversation`** |
| LR-04 | `focal` and `armchairs` cover it. | Covered |
| LR-05 | `under` relation: 1 for a piece on the rug, 0.7 for front legs only. Only when the intent states it. | Covered when the relation's there |
| LR-06 | The prompt asks for "a rug under the seating group", no sizes. | Missing, into v2 |
| LR-07 | Nothing looks at the sofa against the doors. | **Missing: new feature `sofa_back`** |
| LR-08 | `tv_view`, with `VIEWING_DISTANCE` 2.2–4 m. TV size isn't known (TV units, not TVs). | Covered |
| LR-09 | The prompt asks for a lamp; IKEA side tables aren't in the catalog's categories. | Partly: lamp only |
| LR-10 | No side tables in the catalog. | Judge only |
| LR-11 | `blocks_path` and `walkway`. | Covered |
| LR-12 | The prompt always asks for one armchair (the open question in M7). | Missing, into v2 |
| BR-01 | `USE_ZONES.bed`: 0.6 m along the sides (both for 1.4 m and wider); nothing at the foot. | Partly: no foot clearance |
| BR-02 | `bed_head`: head against a wall, ×0.6 under a window. | Covered |
| BR-03 | The prompt says "away from the door"; nothing measures it. | **Missing: new feature `bed_door`** |
| BR-04 | `beside` relation, gap −0.02–0.15 m. Heights aren't checked. | Covered for distance; height into v2 |
| BR-05 | `USE_ZONES.dresser`: 0.6 m. | Conflicts: sources say 0.9 m. Kept at 0.6 m (small Vancouver rooms) unless Ivan says otherwise |
| BR-06 | The prompt: a double bed for a room at least about 3 m across. | Covered |
| DN-01 | `USE_ZONES.dining_table`: 0.6 m around; the prompt says 60 cm. | **Conflicts: sources say 0.75 m at least. Proposed: new feature `dining_room`, scoring 0.75–0.9 m; the 0.6 m hard rule stays** |
| DN-02 | "Sized to the space" in the prompt. | Partly, into v2 |
| DN-03 | `around` relation. | Covered |
| OF-01 | `desk_window` scores a desk near a window, not which way it faces. | **Missing: new feature `desk_light`** (could replace `desk_window`) |
| OF-02 | `USE_ZONES.desk`: 0.75 m. | Covered |
| OF-03 | Not mentioned. | Missing, into v2 |
| ST-01 | Not measured. | Judge only |
| ST-02 | The prompt: bed in a corner away from the door. | Covered in the prompt; `bed_door` will measure it |
| ST-03 | Not measured. | Judge |

### What this leads to

- **New scorer features** (step 2), the best-supported missing `where` rules: `conversation` (LR-03), `bed_door` (BR-03), `sofa_back` (LR-07), and `desk_light` (OF-01). `dining_room` (DN-01) is next if a fifth is wanted.
- **`layout-intent.v2` lines** (step 3): G-08, LR-02, LR-06, LR-09, LR-12, BR-04's height, DN-02, and OF-03.
- **The judge's rubric** (step 5): every `where` and `taste` rule for the room's type.
- **Decisions for Ivan:** the dresser's 0.6 m against 0.9 m (BR-05), and the dining table's 0.6 m against 0.75 m (DN-01). Both are left as they are until you say otherwise.

## Sources

1. U.S. Access Board, 36-inch accessible route width, as cited in [Houzz: How much space you need](https://www.houzz.com/magazine/how-much-space-you-need-and-what-to-do-if-you-dont-have-it-stsetivw-vs~95713633)
2. [Houzz: Key measurements for the perfect living room](https://www.houzz.in/ideabooks/74454687/thumbs/key-measurements-for-the-perfect-living-room)
3. [Homes & Gardens: How far should your coffee table be from your couch?](https://www.homesandgardens.com/solved/how-far-should-your-coffee-table-be-from-your-couch)
4. [Wayfair: Coffee table size guide](https://www.wayfair.com/sca/ideas-and-advice/rooms/coffee-table-size-guide-T1084)
5. [Homes & Gardens: Bedroom clearances, measurements and spacing](https://www.homesandgardens.com/interior-design/bedrooms/an-expert-guide-to-bedroom-clearances-measurements-and-spacing)
6. [Livingetc: Measurement rules for a better bedroom layout](https://www.livingetc.com/advice/measurements-to-know-for-a-better-bedroom-layout)
7. [IKEA: Very small living room ideas](https://www.ikea.com/us/en/rooms/living-room/how-to/maximize-space-in-small-living-room-pub655da950)
8. [Homes & Gardens: Small living room layout rules](https://www.homesandgardens.com/interior-design/living-rooms/small-living-room-layout-rules)
9. [Homes & Gardens: Where should a bed be placed in a room?](https://www.homesandgardens.com/interior-design/bedrooms/where-should-a-bed-be-placed-in-a-room)
10. [Livingetc: Furniture placement rules for living rooms](https://www.livingetc.com/advice/furniture-placement-rules)
11. [Apartment Therapy: Ideal living room layout measurements](https://www.apartmenttherapy.com/living-room-layouts-the-ideal-measurements-for-everything-in-the-room-206734)
12. [Houzz Australia: 7 ways to arrange a living room for conversation](https://www.houzz.com.au/magazine/expert-eye-7-ways-to-arrange-a-living-room-for-conversation-stsetivw-vs~82047872)
13. [Livingetc: Arranging seating for entertaining](https://livingetc.com/advice/hosting-over-the-holidays-heres-how-to-arrange-your-seating-for-a-better-entertaining-space)
14. [Homes & Gardens: Reasons to float a couch](https://homesandgardens.com/solved/reasons-to-float-a-couch)
15. [Ideal Home: The sofa front-legs-on-the-rug rule](https://www.idealhome.co.uk/all-rooms/sofas/sofa-front-legs-on-rug-rule)
16. [Livingetc: Should a bed face a window?](https://livingetc.com/advice/should-a-bed-face-a-window)
17. [Pottery Barn: Living room rug guide](https://potterybarn.com/pages/rug-guide/living-room)
18. [Wayfair: How to place a rug in a living room](https://www.wayfair.ca/sca/ideas-and-advice/guides/how-to-place-a-rug-in-a-living-room-T22286)
19. [Homes & Gardens: Should a sofa face the door?](https://www.homesandgardens.com/interior-design/should-a-sofa-face-the-door)
20. [Livingetc: Should a sofa face the door?](https://livingetc.com/advice/should-a-sofa-face-the-door)
21. [Wikipedia: Optimum HDTV viewing distance](https://en.wikipedia.org/wiki/Optimum_HDTV_viewing_distance)
22. [Sound & Vision: Screen size and seating distance](https://www.soundandvision.com/content/screen-size-and-seating-distance)
23. [Wayfair: End table height](https://www.wayfair.com/sca/ideas-and-advice/guides/end-table-height-how-tall-should-your-side-table-be-T478)
24. [Livingetc: Should your bed face the door?](https://www.livingetc.com/advice/should-a-bed-face-the-door)
25. [Livingetc: Which wall the headboard belongs against](https://livingetc.com/news/bed-headboard-layout-tip)
26. [Wayfair: Finding the right bed size for your space](https://wayfair.com/sca/ideas-and-advice/guides/how-to-find-the-right-bed-size-for-your-space-T23438)
27. [Room & Board: How to measure your dining space](https://www.roomandboard.com/ideas-advice/design-your-space/dining-kitchen/how-to-measure-your-dining-space)
28. [Rayon Design: Dining room rules](https://www.rayon.design/knowledge-base/dining-room/rules)
29. [Ideal Home: Where to position a desk in a home office](https://idealhome.co.uk/home-office/where-to-position-a-desk-in-a-home-office)
30. [Eureka Ergonomic: Desk facing a window](https://eurekaergonomic.com/blogs/eureka-ergonomic-blog/desk-facing-window-for-focus-health)
