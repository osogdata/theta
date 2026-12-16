/** Web preview: no native keyboard to follow. Same exports as keyboard.tsx. */
import { forwardRef, type ReactNode, type Ref } from "react";
import { ScrollView, type ScrollViewProps } from "react-native";
import { makeMutable, useSharedValue, type SharedValue } from "react-native-reanimated";

export function KeyboardRoot({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export const ChatScroll = forwardRef<ScrollView, ScrollViewProps & { bottomOffset: number; inverted?: boolean }>(function ChatScroll({ bottomOffset: _b, inverted: _i, ...props }, ref) {
  return <ScrollView {...props} ref={ref} />;
});

export function FormScroll({ bottomOffset: _b, disableScrollOnKeyboardHide: _d, ...props }: ScrollViewProps & { bottomOffset: number; ref?: Ref<ScrollView>; disableScrollOnKeyboardHide?: boolean }) {
  return <ScrollView {...props} />;
}

export function ComposerScroll({ bottomInset: _b, ...props }: ScrollViewProps & { bottomInset: number }) {
  return <ScrollView {...props} />;
}

/** No keyboard to hold a place for (keyboard.tsx). */
export const keyboardHold = makeMutable(0);
export const keyboardFull = makeMutable(0);

export function StickyComposer({ children }: { bottomInset: number; children: ReactNode }) {
  return <>{children}</>;
}

/** No keyboard to ride: nothing moves. */
export function useRideKeyboard(_bottomInset: number) {
  return undefined;
}

export function showKeyboardFor(input: { focus(): void } | null) {
  input?.focus();
}

export const isKeyboardSliding = () => false;

export function useKeyboardLift(): SharedValue<number> {
  return useSharedValue(0);
}

export function useKeyboardHeight(): number {
  return 0;
}
