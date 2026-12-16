import { defineMessages } from "../core";

/**
 * `QrDialog` (OSO-1543): an invitation link as a QR code. The app's sheet says
 * the same (mobile/src/i18n/messages/qr.ts); the web downloads where the app shares.
 */
export default defineMessages({
  da: {
    open: "QR-kode",
    title: "QR-kode til linket",
    help: "Sæt koden på en plakat eller i et opslag. Den, der scanner den med sin telefon, kommer til dit link.",
    alt: (name: string) => (name ? `QR-kode til ${name}` : "QR-kode til invitationslinket"),
    downloadPng: "Hent PNG",
    downloadSvg: "Hent SVG",
    formats: "PNG til skærm og opslag. SVG til tryk, den kan skaleres frit.",
    couldNotSave: "Kunne ikke gemme billedet.",
  },
  en: {
    open: "QR code",
    title: "QR code for the link",
    help: "Put the code on a poster or in a post. Anyone who scans it with their phone arrives at your link.",
    alt: (name) => (name ? `QR code for ${name}` : "QR code for the invitation link"),
    downloadPng: "Download PNG",
    downloadSvg: "Download SVG",
    formats: "PNG for screens and posts. SVG for print, it scales freely.",
    couldNotSave: "Could not save the picture.",
  },
  kl: {
    open: "QR-kodi",
    title: "Linkimut QR-kodi",
    help: "Kode allagarsiissummut imaluunniit allakkamut ikkuguk. Oqarasuaammik scannerisoq linkinnut pissaaq.",
    alt: (name) => (name ? `QR-kodi: ${name}` : "Qaaqqusissummut linkimut QR-kodi"),
    downloadPng: "PNG aajuk",
    downloadSvg: "SVG aajuk",
    formats: "PNG oqarasuaammut qarasaasiamullu. SVG naqitassanut.",
    couldNotSave: "Asseq toqqorneqarsinnaanngilaq.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "alt", "couldNotSave", "downloadPng", "downloadSvg", "formats", "help", "open", "title",
  ],
});
