import { render } from "lit";

import { appShell } from "./app-shell.ts";

const root = document.querySelector<HTMLDivElement>("#app");
if (root === null) {
  throw new Error("Elemento #app mancante");
}

render(appShell(), root);
