import { initTheme } from "@pelen/kit/themes";
import { render } from "solid-js/web";
import { App } from "./client/App.tsx";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root element not found");
// Default options, so it agrees with the pre-paint script in index.html.
initTheme();
render(() => <App />, root);
