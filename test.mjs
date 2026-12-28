// Self-check for the slanted-ceiling geometry. Run: npm test
import assert from 'node:assert/strict';
import { area, ceiling, wallProfile, profileAt } from './src/geometry.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-3, `${m}: ${a} != ${b}`);
const corner = (x, y, slope = null) => ({ x, y, slope });

// 4 x 3 m room, 2.4 m high; ceiling slopes at 45 deg from a 1 m knee wall on the y=0 side.
const room = { height: 240, c: [corner(0, 0, { knee: 100, pitch: 45 }), corner(400, 0), corner(400, 300), corner(0, 300)] };
const pts = room.c.map(p => [p.x, p.y]);
const { planes, polys } = ceiling(room);
const sum = k => polys[k].reduce((a, p) => a + Math.abs(area(p)), 0);

near(area(pts), 120000, 'floor area');
near(sum(0), 400 * 160, 'flat ceiling area');   // slope reaches 240 at y = 140
near(sum(1), 400 * 140, 'sloped area (plan)');

const side = wallProfile(pts, 1, planes);          // gable wall x=400, y 0 -> 300
assert.deepEqual(side.map(p => p.map(Math.round)), [[0, 100], [140, 240], [300, 240]]);
near(profileAt(side, 70), 170, 'gable height mid-slope');
assert.deepEqual(wallProfile(pts, 0, planes).map(p => p.map(Math.round)), [[0, 100], [400, 100]]); // knee wall
assert.deepEqual(wallProfile(pts, 2, planes).map(p => p.map(Math.round)), [[0, 240], [400, 240]]); // far wall

// Two opposing slopes meet in a ridge below the flat ceiling: flat part vanishes.
room.c[2].slope = { knee: 100, pitch: 30 };
room.c[0].slope.pitch = 30;
const r2 = ceiling(room);
assert.equal(r2.polys[0].length, 0, 'no flat ceiling left');
near(profileAt(wallProfile(pts, 1, r2.planes), 150), 100 + 150 * Math.tan(Math.PI / 6), 'ridge height');

// Clockwise-wound room gives the same result (inward normal flips with winding).
const rev = { height: 240, c: [corner(0, 300), corner(400, 300), corner(400, 0), corner(0, 0, null)] };
rev.c[2].slope = { knee: 100, pitch: 45 }; // wall from (400,0) to (0,0)
const r3 = ceiling(rev);
near(r3.polys[1].reduce((a, p) => a + Math.abs(area(p)), 0), 400 * 140, 'reversed winding sloped area');

console.log('geometry ok');
