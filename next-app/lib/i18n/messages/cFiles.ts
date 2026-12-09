import { defineMessages } from "../core";

/** `FileChip`, `FileLink` and `DocumentBadge`. */
export default defineMessages({
  da: {
    open: (name: string) => `Åbn ${name}`,
    /** The badge on a file with no extension. Shown in capitals. */
    fileFallback: "FIL",
    loadingFile: "Henter filen",
    fileFailed: "Filen kunne ikke hentes her.",
    openFile: "Åbn filen",
    shareOrSave: "Del eller gem",
    /** Saves the file to Downloads. */
    download: "Hent",
  },
  en: {
    open: (name) => `Open ${name}`,
    fileFallback: "FILE",
    loadingFile: "Fetching the file",
    fileFailed: "The file could not be fetched here.",
    openFile: "Open the file",
    shareOrSave: "Share or save",
    download: "Download",
  },
  kl: {
    open: (name) => `${name} ammaruk`,
    fileFallback: "FILI",
    loadingFile: "Fili aaneqarpoq",
    fileFailed: "Fili maani aaneqarsinnaanngilaq.",
    openFile: "Fili ammaruk",
    shareOrSave: "Siammaruk imaluunniit toqqoruk",
    download: "Aajuk",
  },
});
