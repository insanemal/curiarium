import React from "react";
import { createRoot } from "react-dom/client";
import { applyStoredDensity } from "./lib/density";
import "./index.css";
import App from "./ui/App";
import Toaster from "./ui/Toaster";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");
const root = createRoot(el);

// Applied before the first paint: the density is an attribute on `<html>`, so a
// compact user never sees a flash of comfortable spacing while the app boots.
applyStoredDensity();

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
