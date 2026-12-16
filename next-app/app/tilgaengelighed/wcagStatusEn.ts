/**
 * THE ROWS IN ENGLISH, for the statement when Theta is in English: each
 * criterion's name as WCAG 2.1 itself gives it (w3.org/TR/WCAG21), and the
 * plain sentence of wcagStatus.ts translated. The status lives only in
 * wcagStatus.ts; a row added there needs its English here
 * (`__tests__/page.test.tsx` checks every criterion has one).
 */
export const WCAG_EN: Record<string, { name: string; description: string }> = {
  "1.1.1": {
    name: "Non-text Content",
    description:
      "Pictures, icons and buttons have a text that says what they are.",
  },
  "1.2.1": {
    name: "Audio-only and Video-only (Prerecorded)",
    description:
      "Recordings with only sound or only pictures are also available as text.",
  },
  "1.2.2": {
    name: "Captions (Prerecorded)",
    description: "Videos with sound have captions.",
  },
  "1.2.3": {
    name: "Audio Description or Media Alternative (Prerecorded)",
    description: "What a video shows is told by a voice or written as text.",
  },
  "1.3.1": {
    name: "Info and Relationships",
    description:
      "Headings, regions, lists and field names can be read by machines, not just seen.",
  },
  "1.3.2": {
    name: "Meaningful Sequence",
    description: "The screen reader reads in an order that makes sense.",
  },
  "1.3.3": {
    name: "Sensory Characteristics",
    description: "Instructions do not rely only on shape, position or sound.",
  },
  "1.4.1": {
    name: "Use of Color",
    description: "Colour is never the only way to tell things apart.",
  },
  "1.4.2": {
    name: "Audio Control",
    description: "Sound that starts by itself can be stopped.",
  },
  "2.1.1": {
    name: "Keyboard",
    description: "Everything can be used with a keyboard.",
  },
  "2.1.2": {
    name: "No Keyboard Trap",
    description: "You never get stuck with the keyboard.",
  },
  "2.1.4": {
    name: "Character Key Shortcuts",
    description: "Single-key shortcuts can be turned off.",
  },
  "2.2.1": {
    name: "Timing Adjustable",
    description: "There is enough time to read and act.",
  },
  "2.2.2": {
    name: "Pause, Stop, Hide",
    description: "Things that move can be paused.",
  },
  "2.3.1": {
    name: "Three Flashes or Below Threshold",
    description: "Nothing flashes more than three times a second.",
  },
  "2.4.1": {
    name: "Bypass Blocks",
    description: "You can skip past the menu.",
  },
  "2.4.2": { name: "Page Titled", description: "Every page has a title." },
  "2.4.3": {
    name: "Focus Order",
    description: "The keyboard moves in an order that makes sense.",
  },
  "2.4.4": {
    name: "Link Purpose (In Context)",
    description:
      "You can tell where a link leads from the link and the sentence around it.",
  },
  "2.5.1": {
    name: "Pointer Gestures",
    description:
      "Everything you can do by swiping, pinching or dragging can also be done with a single tap.",
  },
  "2.5.2": {
    name: "Pointer Cancellation",
    description:
      "Nothing happens until you let go, so you can slide away and change your mind.",
  },
  "2.5.3": {
    name: "Label in Name",
    description: "A button's spoken name contains the text you see on it.",
  },
  "2.5.4": {
    name: "Motion Actuation",
    description:
      "What you do by shaking or tilting the phone can also be done another way.",
  },
  "3.1.1": {
    name: "Language of Page",
    description: "The screen reader knows which language the page is in.",
  },
  "3.2.1": {
    name: "On Focus",
    description: "Nothing big happens just because something gets focus.",
  },
  "3.2.2": {
    name: "On Input",
    description: "A choice does nothing big without warning.",
  },
  "3.3.1": {
    name: "Error Identification",
    description: "Errors are described in text.",
  },
  "3.3.2": {
    name: "Labels or Instructions",
    description: "Fields have a name or an instruction.",
  },
  "4.1.1": {
    name: "Parsing",
    description: "The page's code is written correctly.",
  },
  "4.1.2": {
    name: "Name, Role, Value",
    description:
      "All buttons and fields have a name, a role and a value the screen reader can read.",
  },

  "1.2.4": { name: "Captions (Live)", description: "Live video has captions." },
  "1.2.5": {
    name: "Audio Description (Prerecorded)",
    description: "What a video shows is told by a voice.",
  },
  "1.3.4": {
    name: "Orientation",
    description: "Works with the phone both upright and sideways.",
  },
  "1.3.5": {
    name: "Identify Input Purpose",
    description:
      "Fields say what they are for, so they can be filled in automatically.",
  },
  "1.4.3": {
    name: "Contrast (Minimum)",
    description: "Text stands out clearly from the background (4.5:1).",
  },
  "1.4.4": {
    name: "Resize Text",
    description: "Text can be made twice as large without anything breaking.",
  },
  "1.4.5": {
    name: "Images of Text",
    description: "Text is real text, not pictures of text.",
  },
  "1.4.10": {
    name: "Reflow",
    description: "Works on a narrow screen without scrolling sideways.",
  },
  "1.4.11": {
    name: "Non-text Contrast",
    description: "Fields, icons and buttons stand out clearly (3:1).",
  },
  "1.4.12": {
    name: "Text Spacing",
    description:
      "Text is not cut off when there is more space between lines and letters.",
  },
  "1.4.13": {
    name: "Content on Hover or Focus",
    description: "Texts that pop up can be closed and stay put.",
  },
  "2.4.5": {
    name: "Multiple Ways",
    description: "You can find pages in more than one way.",
  },
  "2.4.6": {
    name: "Headings and Labels",
    description: "Headings and field names say what they are about.",
  },
  "2.4.7": {
    name: "Focus Visible",
    description: "You can always see where you are with the keyboard.",
  },
  "3.1.2": {
    name: "Language of Parts",
    description:
      "Text in another language is marked, so it is pronounced correctly.",
  },
  "3.2.3": {
    name: "Consistent Navigation",
    description: "The menus are in the same place on every page.",
  },
  "3.2.4": {
    name: "Consistent Identification",
    description: "The same thing has the same name everywhere.",
  },
  "3.3.3": {
    name: "Error Suggestion",
    description: "Error messages say how to fix the error.",
  },
  "3.3.4": {
    name: "Error Prevention (Legal, Financial, Data)",
    description: "Important actions can be checked, confirmed or undone.",
  },
  "4.1.3": {
    name: "Status Messages",
    description: "The screen reader tells you when something new appears.",
  },

  "1.2.6": {
    name: "Sign Language (Prerecorded)",
    description: "Videos have sign language.",
  },
  "1.2.7": {
    name: "Extended Audio Description (Prerecorded)",
    description: "The video pauses to leave room to tell what it shows.",
  },
  "1.2.8": {
    name: "Media Alternative (Prerecorded)",
    description: "Every video is also available as a full text version.",
  },
  "1.2.9": {
    name: "Audio-only (Live)",
    description: "Live sound is also available as text.",
  },
  "1.3.6": {
    name: "Identify Purpose",
    description:
      "What icons and parts of the page are for can be read by machines.",
  },
  "1.4.6": {
    name: "Contrast (Enhanced)",
    description: "Text stands out very clearly from the background (7:1).",
  },
  "1.4.7": {
    name: "Low or No Background Audio",
    description: "Speech in recordings is clear above the background sound.",
  },
  "1.4.8": {
    name: "Visual Presentation",
    description:
      "You choose the text's colours, line width and spacing yourself.",
  },
  "1.4.9": {
    name: "Images of Text (No Exception)",
    description: "All text is real text.",
  },
  "2.1.3": {
    name: "Keyboard (No Exception)",
    description:
      "Everything can be used with a keyboard, with no exceptions at all.",
  },
  "2.2.3": { name: "No Timing", description: "Nothing has a time limit." },
  "2.2.4": {
    name: "Interruptions",
    description: "Interruptions can be postponed or turned off.",
  },
  "2.2.5": {
    name: "Re-authenticating",
    description: "You lose nothing when you have to log in again.",
  },
  "2.2.6": {
    name: "Timeouts",
    description:
      "You are told if you could lose your work by doing nothing for a while.",
  },
  "2.3.2": {
    name: "Three Flashes",
    description: "Nothing flashes more than three times a second.",
  },
  "2.3.3": {
    name: "Animation from Interactions",
    description: "Movement started by something you do can be turned off.",
  },
  "2.4.8": { name: "Location", description: "You can see where you are." },
  "2.4.9": {
    name: "Link Purpose (Link Only)",
    description: "The link's text alone says where it leads.",
  },
  "2.4.10": {
    name: "Section Headings",
    description: "Parts of the page have headings.",
  },
  "2.5.5": {
    name: "Target Size",
    description: "Buttons are at least 44 × 44 points.",
  },
  "2.5.6": {
    name: "Concurrent Input Mechanisms",
    description: "Mouse, touch and keyboard work at the same time.",
  },
  "3.1.3": {
    name: "Unusual Words",
    description: "Unusual words are explained.",
  },
  "3.1.4": {
    name: "Abbreviations",
    description: "Abbreviations are explained.",
  },
  "3.1.5": {
    name: "Reading Level",
    description: "Difficult texts are also available in an easy version.",
  },
  "3.1.6": {
    name: "Pronunciation",
    description: "It says how difficult words are pronounced.",
  },
  "3.2.5": {
    name: "Change on Request",
    description: "Nothing big happens unless you ask for it.",
  },
  "3.3.5": { name: "Help", description: "There is help right where you are." },
  "3.3.6": {
    name: "Error Prevention (All)",
    description: "Everything you send can be checked, confirmed or undone.",
  },
};
