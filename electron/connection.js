const host = document.querySelector("#host");
const error = document.querySelector("#error");
const button = document.querySelector("#connect");
error.textContent = new URLSearchParams(location.search).get("error") || "";
// The page shows once the selected theme is known (the window's own colour fills in until then).
const ready = () => document.documentElement.classList.add("ready");
function applyAppearance(appearance) {
	const root = document.documentElement;
	if (appearance?.mode === "light") root.dataset.mode = "light";
	if (typeof appearance?.background === "string" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(appearance.background)) root.style.setProperty("--bg", appearance.background);
}
setTimeout(ready, 300);
window.lh
	.getConnection()
	.then((settings) => {
		applyAppearance(settings.appearance);
		if (settings.mode === "host") host.value = settings.url;
		else document.querySelector('input[value="local"]').checked = true;
	})
	.catch(() => {
		// Keep a reopen error from the query string; it explains more than this does.
		if (!error.textContent) error.textContent = "Could not load the saved connection.";
	})
	.finally(ready);
for (const type of ["input", "focus"]) {
	host.addEventListener(type, () => {
		document.querySelector('input[value="host"]').checked = true;
	});
}
// Choosing "A host" puts the cursor where the address goes.
document.querySelector('input[value="host"]').addEventListener("change", () => host.focus());
document.querySelector("#connection-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	button.disabled = true;
	error.textContent = "";
	try {
		const url = document.querySelector('input[name="mode"]:checked').value === "host" ? host.value : null;
		const result = await window.lh.setConnection(url);
		if (!result.ok) throw new Error(result.error);
		button.textContent = "Reopening…";
	} catch (failure) {
		error.textContent = failure.message || "Could not connect. Check that the host and Tailscale are running.";
		button.disabled = false;
	}
});
