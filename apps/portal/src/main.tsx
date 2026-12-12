import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { PrivyAuthProvider } from "./components/PrivyAuthProvider";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PrivyAuthProvider>
      <App />
    </PrivyAuthProvider>
  </React.StrictMode>
);
