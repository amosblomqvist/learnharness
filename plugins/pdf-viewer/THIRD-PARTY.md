# Third-Party Notices

This plugin bundles the following open-source libraries inside its built distribution (`dist/`):

- **@anaralabs/lector** (MIT) — React PDF viewer primitives, search, selection, and annotation layers.
- **pdfjs-dist** (Apache-2.0) — PDF parsing, rendering, text layer, and web worker (`assets/pdf.worker.min.js`).
- **pdf-lib** (MIT) — Client-side PDF annotation export (`/Highlight` and note `/Contents`).
- **react** & **react-dom** (MIT) — Isolated plugin UI rendering tree inside the host side-panel container.
- **lucide-react** (ISC) — UI icons.

Full license texts are copied into `dist/licenses/` during `npm run build`.
