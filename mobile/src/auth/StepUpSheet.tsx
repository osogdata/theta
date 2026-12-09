import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import m from "../i18n/messages/twoStep";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SheetTitle } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { TextButton } from "../ui/TextButton";
import { useTheme } from "../ui/theme";
import { useAuthMaybe } from "./AuthProvider";
import { TwoStepForm } from "./TwoStepForm";
import { hostStepUp, readTwoStep, settleStepUp, useStepUpAsked, verifyTwoStep, type TwoStep, type TwoStepMethod } from "./twoStep";

/**
 * THE STEP-UP (OSO-2226, spec D6), one sheet for the whole app, mounted by the
 * shell: an act that needs two-step passed within 15 minutes was refused
 * (`403 twoStepStepUpRequired`), the native transport asked (`requestStepUp`),
 * and this asks for the factor: the passkey, the app's code, or a recovery
 * code. Passed, the transport sends the act once more; closed, the act stays
 * refused and its screen says so as for any refusal.
 *
 * A page in a WebView (/admin) is refused through the cookie and asks with the
 * web's own sheet: the same session, so a factor passed in either counts in both.
 */
export function StepUpSheet() {
  const auth = useAuthMaybe();
  const token = auth?.state.status === "signedIn" ? auth.state.token : null;
  const asked = useStepUpAsked();
  useEffect(() => hostStepUp(), []);
  return (
    <Sheet open={asked && !!token} onClose={() => settleStepUp(false)} maxHeightRatio={0.9}>
      {asked && token ? <Content token={token} /> : null}
    </Sheet>
  );
}

function Content({ token }: { token: string }) {
  const t = useTheme();
  const tm = useT(m);
  const [doc, setDoc] = useState<TwoStep | null>(null);
  const [recovery, setRecovery] = useState(false);
  useEffect(() => {
    let gone = false;
    void readTwoStep(token).then((d) => !gone && setDoc(d));
    return () => {
      gone = true;
    };
  }, [token]);
  const verify = async (method: TwoStepMethod, code?: string) => {
    const refused = await verifyTwoStep(token, method, code);
    if (!refused) settleStepUp(true);
    return refused;
  };
  return (
    <View style={styles.wrap}>
      <SheetTitle>{recovery ? tm.recoveryHeading : tm.stepUpTitle}</SheetTitle>
      <View style={styles.body}>
        <Text style={[styles.text, { color: t.muted }]}>{recovery ? tm.recoveryIntro : tm.stepUpIntro}</Text>
        <TwoStepForm key={recovery ? "recovery" : "factor"} kind={recovery ? "recovery" : "factor"} methods={doc?.methods ?? null} verify={verify} />
        {doc?.methods.recoveryCode !== false && (
          <TextButton
            label={recovery ? (doc?.methods.totp === false ? tm.usePasskey : tm.codeLabel) : tm.useRecoveryCode}
            onPress={() => setRecovery(!recovery)}
            hitSlop={12}
            style={styles.link}
          />
        )}
        <Button label={tm.cancel} variant="outline" onPress={() => settleStepUp(false)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingBottom: 12 },
  body: { marginHorizontal: 24, gap: 16 },
  text: { fontSize: 15, lineHeight: 21 },
  link: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
});
