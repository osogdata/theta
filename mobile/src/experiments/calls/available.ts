import type { Me } from "../../auth/AuthProvider";
import ThetaCalls from "../../../modules/theta-calls";

/** The member switched the `calls` experiment on (Indstillinger → Konto → Eksperimentelt). */
export function callsOn(me: Me | null): boolean {
  return !!me?.enabledExperiments?.includes("calls");
}

/**
 * The one gate every call surface asks: this build has the native module, the
 * module says it can ring (`callCapabilities`), and the experiment is on. False
 * on the web, in Expo Go and on a binary from before the module, so an OTA
 * update shows no call UI there.
 */
export function callsAvailable(me: Me | null, mod: typeof ThetaCalls = ThetaCalls): boolean {
  return mod != null && mod.callCapabilities().includes("calls") && callsOn(me);
}

/** A debug APK's spike tools (A3, Android only): the debug row under the Opkald switch. */
export function debugToolsOn(mod: typeof ThetaCalls = ThetaCalls): boolean {
  return mod?.debugTools === true;
}
