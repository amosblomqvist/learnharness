"use strict";
const address = document.getElementById("address"), note = document.getElementById("note");
window.connection.current().then((value) => { address.value = value; address.select(); });
document.getElementById("cancel").addEventListener("click", () => window.connection.cancel());
document.addEventListener("keydown", (event) => { if (event.key === "Escape") window.connection.cancel(); });
document.getElementById("form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const error = await window.connection.save(address.value);
	if (!error) return;
	note.textContent = error;
	note.setAttribute("data-error", "");
});
