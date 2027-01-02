"use client";

import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { useDisclosure } from "@/components/disclosure-store";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { TranscriptChevron, TranscriptWorkingLabel, transcriptDisclosureTriggerClass } from "@/components/transcript-entry";
import type { ComponentProps, ReactNode } from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
} from "react";
import { Streamdown } from "streamdown";

import { transformMathDelimiters } from "@/src/core";
import { streamdownPlugins, streamdownRehypePlugins, streamdownRemend } from "./message";
import { mdComponents } from "@/components/md-blocks";

interface ReasoningContextValue {
  isStreaming: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

export const useReasoning = () => {
  const context = useContext(ReasoningContext);
  if (!context) {
    throw new Error("Reasoning components must be used within Reasoning");
  }
  return context;
};

export type ReasoningProps = Omit<ComponentProps<typeof Collapsible>, "defaultOpen"> & {
  isStreaming?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export const Reasoning = memo(
  ({
    className,
    isStreaming = false,
    open,
    onOpenChange,
    children,
    ...props
  }: ReasoningProps) => {
    // Start at the Agent thinking setting. Streaming never overrides a
    // manual toggle, the setting, or the session-wide keyboard toggle.
    const [ownOpen, setOwnOpen] = useDisclosure("agentThinking");
    const isOpen = open ?? ownOpen;
    const setIsOpen = useCallback(
      (next: boolean) => {
        setOwnOpen(next);
        onOpenChange?.(next);
      },
      [setOwnOpen, onOpenChange]
    );
    const handleOpenChange = useCallback(
      (newOpen: boolean) => {
        setIsOpen(newOpen);
      },
      [setIsOpen]
    );

    const contextValue = useMemo(
      () => ({ isOpen, isStreaming, setIsOpen }),
      [isOpen, isStreaming, setIsOpen]
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible
          className={cn("not-prose", className)}
          onOpenChange={handleOpenChange}
          open={isOpen}
          {...props}
        >
          {children}
        </Collapsible>
      </ReasoningContext.Provider>
    );
  }
);

export type ReasoningTriggerProps = ComponentProps<typeof CollapsibleTrigger> & {
  /** Return to this block before its pinned toggle collapses it. */
  onPinnedCollapse?: (block: HTMLElement) => void;
};

export const ReasoningTrigger = memo(
  ({
    className,
    children,
    onPinnedCollapse,
    ...props
  }: ReasoningTriggerProps) => {
    const { isStreaming, isOpen } = useReasoning();

    return (
      <CollapsibleTrigger
        className={cn(
          /* The heading register (owner round 4, 2026-10-05): the small
             mono caps of the card eyebrows — matching YOUR THINKING, whose
             rail offsets it by exactly the one-character difference. */
          transcriptDisclosureTriggerClass, "font-medium uppercase tracking-wide",
          /* An open block keeps its toggle at the scroller's top until the
             block ends (#120). z-20 clears the thinking's z-10 copy corners. */
          isOpen && "sticky top-0 z-20 bg-background",
          className
        )}
        {...props}
        /* FOCUS HYGIENE (owner, keyboard round 2026-10-10): a pointer click
           on the thinking toggle must not leave focus here — the learner's
           next Enter submits, it must not re-toggle. Radix composes this
           with its own toggle handler. */
        onClick={(e) => {
          // Collapsing from the stuck position would leave the reader far
          // below the block: jump to its top before Radix collapses it.
          if (isOpen && onPinnedCollapse) {
            const block = e.currentTarget.parentElement;
            if (block && block.getBoundingClientRect().top < e.currentTarget.getBoundingClientRect().top) {
              onPinnedCollapse(block);
            }
          }
          blurAfterPointerClick(e);
        }}
      >
        {children ?? (
          <>
            {/* A finished row has just text and a chevron, pairing with
                the learner's "Your thinking" heading. */}
            {isStreaming ? <TranscriptWorkingLabel label="Thinking" text="Thinking..." /> : <span>AGENT’S THINKING</span>}
            <TranscriptChevron />
          </>
        )}
      </CollapsibleTrigger>
    );
  }
);

export type ReasoningSegment = { key: string | number; text: string; streaming: boolean };

export type ReasoningContentProps = Omit<ComponentProps<typeof CollapsibleContent>, "children"> & {
  children: string | readonly ReasoningSegment[];
};

// Shares message.tsx's Streamdown config (math delimiters, dark mermaid,
// remark-breaks) — reasoning renders the same contract as message text.

const ReasoningStreamdown = memo(function ReasoningStreamdown({
  text,
  isStreaming,
}: {
  text: string;
  isStreaming: boolean;
}) {
  return (
    <Streamdown
      components={mdComponents}
      plugins={streamdownPlugins}
      rehypePlugins={streamdownRehypePlugins}
      remend={streamdownRemend}
      mode={isStreaming ? "streaming" : "static"}
      parseIncompleteMarkdown={isStreaming}
    >
      {transformMathDelimiters(text)}
    </Streamdown>
  );
});

/** Repairs unfinished Markdown only while the thinking streams (see MessageResponse). */
const ReasoningMarkdown = memo(function ReasoningMarkdown({ children, streaming }: { children: string; streaming?: boolean }) {
  const context = useReasoning();
  const isStreaming = streaming ?? context.isStreaming;
  return <ReasoningStreamdown text={children} isStreaming={isStreaming} />;
});

function sameReasoningChildren(
  a: ReasoningContentProps["children"],
  b: ReasoningContentProps["children"],
): boolean {
  if (a === b) return true;
  if (typeof a === "string" || typeof b === "string") return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const prev = a[i]!;
    const next = b[i]!;
    if (prev.key !== next.key || prev.text !== next.text || prev.streaming !== next.streaming) return false;
  }
  return true;
}

function areReasoningContentPropsEqual(prev: ReasoningContentProps, next: ReasoningContentProps): boolean {
  if (!sameReasoningChildren(prev.children, next.children)) return false;
  const prevKeys = Object.keys(prev) as (keyof ReasoningContentProps)[];
  const nextKeys = Object.keys(next) as (keyof ReasoningContentProps)[];
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (key === "children") continue;
    if (!Object.prototype.hasOwnProperty.call(next, key) || !Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export const ReasoningContent = memo(
  ({ className, children, ...props }: ReasoningContentProps) => (
    <CollapsibleContent
      className={cn(
        "mt-4 text-sm [&>*+*]:mt-3",
        "data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2 text-(--lh-transcript-quiet) outline-none data-[state=closed]:animate-out data-[state=open]:animate-in",
        className
      )}
      {...props}
    >
      {typeof children === "string" ? <ReasoningMarkdown>{children}</ReasoningMarkdown> :
        children.map(segment => <ReasoningMarkdown key={segment.key} streaming={segment.streaming}>{segment.text}</ReasoningMarkdown>)}
    </CollapsibleContent>
  ),
  areReasoningContentPropsEqual,
);

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
