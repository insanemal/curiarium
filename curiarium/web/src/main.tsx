import React from "react";
import { createRoot } from "react-dom/client";
import "./index.css"; 
import App from "./ui/App";
import Toaster from "./ui/Toaster";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");
const root = createRoot(el);

// Rendered synchronously: the URL decides the destination, so there is no boot
// decision to make before the first paint (that gate existed to choose between
// Files and Projects, and the mode is gone). Nothing here awaits, so a slow or
// failed request can no longer hold the first paint back.
root.render(
  <React.StrictMode>
    <>
      <App />
      <Toaster />
    </>
  </React.StrictMode>
);
