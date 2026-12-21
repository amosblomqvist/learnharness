/** Optional local rendering environment; never installs during a model turn. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const environment = path.join(root, ".visual-python");
function run(binary, args) {
	const result = spawnSync(binary, args, { cwd: root, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`Renderer setup failed (${result.status}). Manim requires native Cairo/Pango dependencies; see docs/selection-visualizations.md.`);
}
run(process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3"), ["-m", "venv", environment]);
const python = path.join(environment, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
run(python, ["-m", "pip", "install", "-r", path.join(root, "scripts", "visuals", "requirements.txt")]);
run(python, ["-c", "import matplotlib,manim; print('Matplotlib',matplotlib.__version__,'Manim',manim.__version__)"]);
console.log(`Local visual renderers ready: ${python}`);
