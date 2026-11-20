import { makeBackup } from "./lib/backup";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import { installGlobalHandlers } from "./lib/faults";
import "./index.css";

installGlobalHandlers();
makeBackup("session start"); // identical snapshots are skipped, so this only records real changes

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><ErrorBoundary label="Application"><App /></ErrorBoundary></React.StrictMode>);
