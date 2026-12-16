import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { StyleSheet } from "react-native";

import { Sheet } from "./Sheet";
import { useTheme } from "./theme";
import { SheetRow, SheetRows, type SheetIcon } from "./SheetRow";
import { Text } from "./Text";

export type SheetAction = { text: string; icon: SheetIcon; destructive?: boolean; onPress: () => void };

type Open = { title?: string; actions: SheetAction[]; dropsCaret?: boolean };

/** `dropsCaret`: a form's choice, it takes the focus from the page's field (Sheet's, OSO-1549). */
type Show = (title: string | undefined, actions: SheetAction[], options?: { dropsCaret?: boolean }) => void;
const ShowSheet = createContext<Show>(() => {});

/**
 * A FEW CHOICES, IN THE APP'S OWN DRAWER — the bottom sheet Forlad gruppen
 * and Log ud open, not the system's alert box Android drew in its place
 * (Thea, 2026-10-08): a screen asks for it with `useActionSheet()` and a list
 * of rows. The chosen row closes it and runs; a drawer the row opens comes up
 * once this one is down (ui/Sheet.tsx), over Skriv opslag too.
 */
export function ActionSheetProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState(false);
  const show = useCallback<Show>((title, actions, options) => {
    setOpen({ title, actions, dropsCaret: options?.dropsCaret });
    setShown(true);
  }, []);
  return (
    <ShowSheet.Provider value={show}>
      {children}
      <Sheet open={shown} onClose={() => setShown(false)} dropsCaret={!!open?.dropsCaret}>
        {open?.title ? <Text accessibilityRole="header" style={[styles.title, { color: t.muted }]}>{open.title}</Text> : null}
        <SheetRows>
          {open?.actions.map((a) => (
            <SheetRow
              key={a.text}
              icon={a.icon}
              label={a.text}
              destructive={a.destructive}
              onPress={() => {
                setShown(false);
                a.onPress();
              }}
            />
          ))}
        </SheetRows>
      </Sheet>
    </ShowSheet.Provider>
  );
}

/** Opens the app's drawer with these rows (and, above them, what they are about). */
export function useActionSheet() {
  return useContext(ShowSheet);
}

const styles = StyleSheet.create({
  title: { fontSize: 13, paddingHorizontal: 20, paddingBottom: 8 },
});
