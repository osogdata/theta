import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Faq, type FaqTopic } from "../Faq";
import { FaqText } from "../FaqText";

const topics: FaqTopic[] = [
  {
    name: "Theta",
    count: "2 spørgsmål",
    questions: [
      { question: "Hvad er Theta?", answer: <p>Et medborgerhus.</p> },
      { question: "Hvem ejer Theta?", answer: <p>Foreningen.</p> },
    ],
  },
  { name: "Økonomi", count: "1 spørgsmål", questions: [{ question: "Hvem betaler?", answer: <p>Fonde.</p> }] },
];

/** Both shapes are in the page; CSS shows one. The computer's is the first, the phone's the second. */
function shapes() {
  const { container } = render(<Faq topics={topics} topicsLabel="Emner" />);
  const [computer, phone] = Array.from(container.children) as HTMLElement[];
  return { computer: within(computer), phone: within(phone) };
}

describe("Faq on a computer", () => {
  it("lists the topics and shows the chosen topic's questions", () => {
    const { computer } = shapes();
    const list = computer.getByRole("list", { name: "Emner" });
    expect(within(list).getByRole("button", { name: "Theta" })).toHaveAttribute("aria-pressed", "true");
    expect(computer.getByRole("button", { name: "Hvad er Theta?" })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "Økonomi" }));
    expect(computer.queryByRole("button", { name: "Hvad er Theta?" })).toBeNull();
    expect(computer.getByRole("button", { name: "Hvem betaler?" })).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps one answer open at a time, and closes it on a second tap", () => {
    const { computer } = shapes();
    const first = computer.getByRole("button", { name: "Hvad er Theta?" });
    const second = computer.getByRole("button", { name: "Hvem ejer Theta?" });
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(second);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-expanded", "false");
  });
});

describe("Faq on a phone", () => {
  it("opens with every topic shut, then one topic at a time, and closes the open one on a tap", () => {
    const { phone } = shapes();
    const theta = phone.getByRole("button", { name: /^Theta/ });
    const money = phone.getByRole("button", { name: /^Økonomi/ });
    expect(theta).toHaveAttribute("aria-expanded", "false");
    expect(money).toHaveAttribute("aria-expanded", "false");
    expect(money).toHaveTextContent("1 spørgsmål");
    fireEvent.click(theta);
    expect(theta).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(money);
    expect(theta).toHaveAttribute("aria-expanded", "false");
    expect(money).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(money);
    expect(money).toHaveAttribute("aria-expanded", "false");
  });
});

describe("FaqText", () => {
  it("draws paragraphs, lists, bold and links, Theta's own pages through the router", () => {
    const { container } = render(
      <FaqText text={"Først **fed** og *kursiv*.\n\n- et\n- to\n\n1. a\n2. b\n\nSe [gruppen](/grupper/1) og [GitHub](https://github.com)."} />,
    );
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelector("ul")!.children).toHaveLength(2);
    expect(container.querySelector("ol")!.children).toHaveLength(2);
    expect(container.querySelector("strong")).toHaveTextContent("fed");
    expect(container.querySelector("em")).toHaveTextContent("kursiv");
    expect(screen.getByRole("link", { name: "gruppen" })).toHaveAttribute("href", "/grupper/1");
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("draws -> as an arrow, inside bold too", () => {
    const { container } = render(<FaqText text={"Gå til **Profil**->Indstillinger -> **Sprog -> Dansk**."} />);
    expect(container.querySelector("p")).toHaveTextContent("Gå til Profil → Indstillinger → Sprog → Dansk.");
  });
});
