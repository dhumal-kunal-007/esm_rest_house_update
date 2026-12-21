import type { ReactNode } from "react";

interface AccordionProps {
  id: string;
  title: string;
  summary?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}

function Accordion({ id, title, summary, expanded, onToggle, children }: AccordionProps) {
  const triggerId = `${id}-trigger`;
  const panelId = `${id}-panel`;

  return (
    <section className={`customize-accordion${expanded ? " is-open" : ""}`}>
      <h2 className="customize-accordion-heading">
        <button
          type="button"
          id={triggerId}
          className="customize-accordion-trigger"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={onToggle}
        >
          <span className="customize-accordion-title">{title}</span>
          {summary && (
            <span className="customize-accordion-summary">{summary}</span>
          )}
          <svg
            className="customize-accordion-chevron"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <path d="m5 7.5 5 5 5-5" />
          </svg>
        </button>
      </h2>
      <div
        id={panelId}
        className="customize-accordion-panel"
        role="region"
        aria-labelledby={triggerId}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div className="customize-accordion-panel-inner">{children}</div>
      </div>
    </section>
  );
}

export default Accordion;
