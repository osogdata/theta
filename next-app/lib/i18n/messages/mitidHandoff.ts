import { defineMessages } from "../core";

/** The page that hands a MitID result from the browser back to the app (lib/mitidHandoff.ts). */
export default defineMessages({
  da: {
    title: "Tilbage til Theta",
    body: "Tryk på knappen for at vende tilbage til Theta-appen og gøre MitID-verificeringen færdig.",
    open: "Åbn Theta",
    stuck: "Sker der ikke noget, når du trykker? Så kan du verificere dig på app.theta.dk i en anden browser, fx Chrome eller Firefox.",
  },
  en: {
    title: "Back to Theta",
    body: "Tap the button to go back to the Theta app and finish verifying with MitID.",
    open: "Open Theta",
    stuck: "Nothing happens when you tap? Then verify on app.theta.dk in another browser, such as Chrome or Firefox.",
  },
  kl: {
    title: "Theta-mut uterit",
    body: "Theta-app-imut uterniarlutit MitID-millu uppernarsaaneq naammassiniarlugu attataasaq tooruk.",
    open: "Theta ammaruk",
    stuck: "Toorukku pisoqanngila? Taava app.theta.dk-mi browseri alla atorlugu uppernarsarneqarsinnaavutit, soorlu Chrome Firefoxiluunniit.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["title", "body", "open", "stuck"],
});
