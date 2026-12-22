import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";

describe("Button", () => {
  it("appelle onPress au clic", () => {
    const onPress = vi.fn();
    render(<Button label="Valider" onPress={onPress} />);
    fireEvent.click(screen.getByRole("button", { name: "Valider" }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("ne réagit pas désactivé", () => {
    const onPress = vi.fn();
    render(<Button label="Prono fermé" onPress={onPress} disabled />);
    fireEvent.click(screen.getByRole("button"));
    expect(onPress).not.toHaveBeenCalled();
  });
});
