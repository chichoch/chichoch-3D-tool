# Room Sketch

Browser tool for sketching rooms in 3D while renovating: free-form floor plans, slanted
ceilings, colours and wallpapers, doors/windows, furniture boxes. Metric (cm in, m / m² out).
Works on phones and desktops.

## Use

Open `dist/index.html` in a browser. No server or install needed; it is one self-contained file
and can be hosted anywhere static.

- **Plan**: tap to select, drag corner handles to reshape, `+` on a wall adds a corner.
- **3D**: Orbit (look in from outside) or Walk (stand inside). Tap a surface to select it.
- **File → Download shareable page (.html)**: one file with the viewer and your design inside.
  Send it to anyone; it opens offline in view mode, with an *Edit this plan* button.
- **File → Save project (.json)** / **Open project…**: your working file. Open also accepts a shared `.html`.
- Work is autosaved in the browser between visits.

## Develop

```
npm install
npm run build   # src/ -> dist/index.html
npm test        # geometry self-check
npm run serve   # http://localhost:8123
```

`src/geometry.js` is the slanted-ceiling maths, `src/main.js` everything else.
