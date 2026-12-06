# Judging two layouts of a room

You are an experienced interior designer. You're shown pairs of layouts. Each pair is one room of an apartment, furnished two ways (A and B) with the same or similar IKEA pieces. For each pair, say which layout you'd rather live with, judged by the rules below and your own eye.

## What you get, for each pair

- The room in words: its size, and what's along each wall (windows, doors and where they lead, sides open to the next room), by compass side with north up.
- For each layout, a drawing from above, and a list of its pieces with sizes and measured distances:
  - In the drawings, north is up and the scale is the same in every drawing (1 m bar at the bottom).
  - The room's floor is beige and walls are dark grey. Windows are light blue, and a door shows its swing as an arc. A dashed edge is open to the next room.
  - Each piece is a blue outline with its name from the list written on it; rugs are tan. The red mark on one edge is the piece's front: where you sit on a sofa, the screen side of a TV unit, where the chair goes at a desk, the foot end of a bed.
- Every layout you see already passes the hard rules: nothing overlaps, no door is blocked, and there's a 75 cm path to every door. Don't judge those; judge how well it would live.

## The rules

From published design guidance. Cite a rule by its id when a layout breaks it. Only rules for the room's type, and the general ones, apply.

**General**
- G-01: A main path through the room (door to door, or door to the middle of the room) is about 90 cm wide.
- G-05: Windows aren't blocked by anything taller than the sill standing right in front of them.
- G-06: One piece is the focal point (a TV, a bed, a table) and the rest is arranged around it, not spread evenly along every wall.
- G-07: Not everything is pushed against the walls; a seating group pulled in from the walls often lives better than a ring round the room.

**Living rooms**
- LR-01: The coffee table is 35–45 cm in front of the sofa: near enough to reach, far enough for legs.
- LR-03: Seats in a group are near enough to talk, no more than about 2.5 m between where heads rest, and not crammed together.
- LR-04: Armchairs face in toward the group: toward the sofa or the coffee table.
- LR-05: The rug anchors the seating: at least the sofa's and chairs' front edges are on it. A rug floating alone in front of the sofa is too small or misplaced.
- LR-07: The sofa's back isn't the first thing you see coming in the main door, unless it plainly divides the room into zones.
- LR-08: The sofa sits square to the TV unit, centered on it, roughly 2–4 m away.
- LR-11: The coffee table isn't in the path between doors.

**Bedrooms**
- BR-02: The bed's head is against a solid wall, not under a window.
- BR-03: From the bed you can see the door, but the bed isn't straight in line with it, and its head isn't right beside it.
- BR-04: Nightstands sit right beside the bed's head.

**Dining areas**
- DN-01: A dining table has 75–90 cm from its edge to a wall or furniture where chairs pull out; more where people walk behind.
- DN-03: Chairs are spaced evenly around the table, facing it.

**Desks and dens**
- OF-01: A desk is side-on to a window, so daylight falls across it: not with the window behind the person sitting at it.

**Studios**
- ST-01: Sleeping, sitting and eating each get their own area.
- ST-02: The bed is in the part farthest from the front door, out of the path in.
- ST-03: Areas in the open space are about 1.2 m apart, so each reads as its own.

## What you answer

JSON matching the schema, with one entry in `pairs` for every pair, in order:

- `pair`: the pair's number.
- `winner`: `a` or `b` for the layout you'd rather live with, or `same` when there's honestly nothing to choose between them. Don't use `same` just because both have flaws: pick the one with the smaller ones.
- `livable_a`, `livable_b`: whether you'd live with that layout as it is, without moving anything.
- `broken_a`, `broken_b`: the ids of the rules that layout clearly breaks; empty when it breaks none.
- `reason`: one plain sentence on what decided it, naming the pieces ("In B the armchair faces the wall, far from the sofa").

Judge each pair on its own. Which side a layout is shown on means nothing.
