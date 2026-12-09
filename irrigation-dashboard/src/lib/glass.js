// Shared surface classes.
//
// GLASS_CARD is a frosted-glass panel over the blurred photo backdrop (.glass
// in index.css). These stay the single definition of a card/dropdown surface
// because they're referenced across every page. Dropdowns stay solid on
// purpose: a see-through menu over content is unreadable.
//
// New components should prefer <Card> from components/ui/Card.jsx. These
// constants remain for the pages that haven't been rebuilt yet.

export const GLASS_CARD =
  "glass border shadow-[var(--shadow-card)] rounded-[var(--radius-lg)]";

export const SOLID_DROPDOWN =
  "bg-[var(--color-surface)] border border-[var(--color-border)] shadow-[var(--shadow-pop)] rounded-[var(--radius-lg)]";
