"use client";

import { rehypeTranscriptMath, transcriptMath, transcriptMathRemarkOnly } from "@/components/transcript-math";
import { Button } from "@/components/ui/button";
import {
  ButtonGroup,
  ButtonGroupText,
} from "@/components/ui/button-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ComponentProps, HTMLAttributes, ReactElement } from "react";
import type { LhViewMessage, PluginInlineDecoratorScope } from "@/src/core";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import remarkBreaks from "remark-breaks";
import {
  defaultRehypePlugins,
  Streamdown,
  type PluginConfig,
  type StreamdownProps,
} from "streamdown";
import { mdComponents } from "@/components/md-blocks";
import { repairMathForDisplay, transformMathDelimiters } from "@/src/core";
import { rehypeGluePunctuation } from "@/components/md-nobreak";
import {
  getActiveInlineDecoratorSourceVersion,
  rehypePluginInlineDecorators,
  subscribeActiveInlineDecoratorSource,
} from "@/components/md-inline-decorators";
import { usePluginManager } from "@/components/plugins";
import { gapBlanksHandlers } from "@/components/md-gap-blanks";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: LhViewMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full max-w-[95%] flex-col gap-2",
      from === "user" ? "is-user ml-auto justify-end" : "is-assistant",
      className
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "is-user:dark flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm",
      "group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-foreground",
      "group-[.is-assistant]:text-foreground",
      className
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({
  className,
  children,
  ...props
}: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props}>
    {children}
  </div>
);

export type MessageActionProps = ComponentProps<typeof Button> & {
  tooltip?: string;
  label?: string;
};

export const MessageAction = ({
  tooltip,
  children,
  label,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: MessageActionProps) => {
  const button = (
    <Button size={size} type="button" variant={variant} {...props}>
      {children}
      <span className="sr-only">{label || tooltip}</span>
    </Button>
  );

  if (tooltip) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>
            <p>{tooltip}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return button;
};

interface MessageBranchContextType {
  currentBranch: number;
  totalBranches: number;
  goToPrevious: () => void;
  goToNext: () => void;
  branches: ReactElement[];
  setBranches: (branches: ReactElement[]) => void;
}

const MessageBranchContext = createContext<MessageBranchContextType | null>(
  null
);

const useMessageBranch = () => {
  const context = useContext(MessageBranchContext);

  if (!context) {
    throw new Error(
      "MessageBranch components must be used within MessageBranch"
    );
  }

  return context;
};

export type MessageBranchProps = HTMLAttributes<HTMLDivElement> & {
  defaultBranch?: number;
  onBranchChange?: (branchIndex: number) => void;
};

export const MessageBranch = ({
  defaultBranch = 0,
  onBranchChange,
  className,
  ...props
}: MessageBranchProps) => {
  const [currentBranch, setCurrentBranch] = useState(defaultBranch);
  const [branches, setBranches] = useState<ReactElement[]>([]);

  const handleBranchChange = useCallback(
    (newBranch: number) => {
      setCurrentBranch(newBranch);
      onBranchChange?.(newBranch);
    },
    [onBranchChange]
  );

  const goToPrevious = useCallback(() => {
    const newBranch =
      currentBranch > 0 ? currentBranch - 1 : branches.length - 1;
    handleBranchChange(newBranch);
  }, [currentBranch, branches.length, handleBranchChange]);

  const goToNext = useCallback(() => {
    const newBranch =
      currentBranch < branches.length - 1 ? currentBranch + 1 : 0;
    handleBranchChange(newBranch);
  }, [currentBranch, branches.length, handleBranchChange]);

  const contextValue = useMemo<MessageBranchContextType>(
    () => ({
      branches,
      currentBranch,
      goToNext,
      goToPrevious,
      setBranches,
      totalBranches: branches.length,
    }),
    [branches, currentBranch, goToNext, goToPrevious]
  );

  return (
    <MessageBranchContext.Provider value={contextValue}>
      <div
        className={cn("grid w-full gap-2 [&>div]:pb-0", className)}
        {...props}
      />
    </MessageBranchContext.Provider>
  );
};

export type MessageBranchContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageBranchContent = ({
  children,
  ...props
}: MessageBranchContentProps) => {
  const { currentBranch, setBranches, branches } = useMessageBranch();
  const childrenArray = useMemo(
    () => (Array.isArray(children) ? children : [children]),
    [children]
  );

  // Use useEffect to update branches when they change
  useEffect(() => {
    if (branches.length !== childrenArray.length) {
      setBranches(childrenArray);
    }
  }, [childrenArray, branches, setBranches]);

  return childrenArray.map((branch, index) => (
    <div
      className={cn(
        "grid gap-2 overflow-hidden [&>div]:pb-0",
        index === currentBranch ? "block" : "hidden"
      )}
      key={branch.key}
      {...props}
    >
      {branch}
    </div>
  ));
};

export type MessageBranchSelectorProps = ComponentProps<typeof ButtonGroup>;

export const MessageBranchSelector = ({
  className,
  ...props
}: MessageBranchSelectorProps) => {
  const { totalBranches } = useMessageBranch();

  // Don't render if there's only one branch
  if (totalBranches <= 1) {
    return null;
  }

  return (
    <ButtonGroup
      className={cn(
        "[&>*:not(:first-child)]:rounded-l-md [&>*:not(:last-child)]:rounded-r-md",
        className
      )}
      orientation="horizontal"
      {...props}
    />
  );
};

export type MessageBranchPreviousProps = ComponentProps<typeof Button>;

export const MessageBranchPrevious = ({
  children,
  ...props
}: MessageBranchPreviousProps) => {
  const { goToPrevious, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Previous branch"
      disabled={totalBranches <= 1}
      onClick={goToPrevious}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronLeftIcon size={14} />}
    </Button>
  );
};

export type MessageBranchNextProps = ComponentProps<typeof Button>;

export const MessageBranchNext = ({
  children,
  ...props
}: MessageBranchNextProps) => {
  const { goToNext, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Next branch"
      disabled={totalBranches <= 1}
      onClick={goToNext}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronRightIcon size={14} />}
    </Button>
  );
};

export type MessageBranchPageProps = HTMLAttributes<HTMLSpanElement>;

export const MessageBranchPage = ({
  className,
  ...props
}: MessageBranchPageProps) => {
  const { currentBranch, totalBranches } = useMessageBranch();

  return (
    <ButtonGroupText
      className={cn(
        "border-none bg-transparent text-muted-foreground shadow-none",
        className
      )}
      {...props}
    >
      {currentBranch + 1} of {totalBranches}
    </ButtonGroupText>
  );
};

export type MessageResponseProps = ComponentProps<typeof Streamdown> & {
  /** Text still arriving. Only then are unfinished Markdown constructs
   * repaired: on finished text the repair misreads the `[` of an interval
   * like $[n,\infty)$ as an unfinished link and appends
   * "](streamdown:incomplete-link)". */
  streaming?: boolean;
  /** Optional inline plugin decorator scope (static mode only; omitted/undefined keeps decoration off). */
  decorationScope?: PluginInlineDecoratorScope;
};

// Type-only version skew: @streamdown/code bundles shiki@3 types while
// streamdown@2.5 expects shiki@4 types. Both work at runtime (each ships its
// own highlighter); the cast papers over the .d.ts mismatch.
//
// Standard dollar authoring (owner, 2026-10-12): $...$ inline, $$ fenced
// on separate lines for display. transformMathDelimiters stays as the
// compatibility reader for old \(...\)/\[...\] content; its two-dollar
// output remains valid alongside native single-dollar math.
//
// remark-breaks rides in the cjk plugin's remarkPluginsAfter slot (public
// PluginConfig API): Streamdown's bare `remarkPlugins` PROP would REPLACE the
// defaults ([remark-gfm, codeMeta]), silently dropping GFM and code-fence
// metastring parsing. The slot appends after the defaults, which is the
// standard remark-gfm → remark-breaks order.
//
// MERMAID is app-owned since the chrome-melt wave (2026-09-19): the md-blocks
// `code` override intercepts mermaid fences and renders via
// components/mermaid-render.ts — streamdown's internal mermaid machinery
// (the plugin entry + the `mermaid` prop) is retired with it.
export const streamdownPlugins = {
  cjk: {
    ...cjk,
    remarkPluginsAfter: [...cjk.remarkPluginsAfter, remarkBreaks],
  },
  code,
  math: transcriptMath,
} as unknown as PluginConfig;

/** Streamdown plugins for MessageResponse and ReasoningMarkdown, where
 * `rehypeTranscriptMath` runs explicitly inside `rehypePlugins` before
 * inline decorators and punctuation glue instead of running a second time
 * in Streamdown's trailing math slot. */
export const messageStreamdownPlugins = {
  ...streamdownPlugins,
  math: transcriptMathRemarkOnly,
} as unknown as PluginConfig;

// Remend's incomplete-HTML heuristic mistakes `<b` in `$a<b$` for a
// partial tag and deletes the remaining source before math can tokenize.
// Preserve that text (unfinished prose HTML may show literally); Streamdown's
// separate sanitization/hardening and all other Markdown repairs stay enabled.
// Don't append emphasis closers for literal gaps ("茶 ___ 水"). A fresh
// pair of bracketing handlers per remend invocation keeps their snapshot local.
export const streamdownRemend = {
  htmlTags: false,
  get handlers() { return gapBlanksHandlers(); },
};

// Model output must not load remote images: a rendered
// ![x](https://host/?d=...) sends data out with no click. Streamdown's
// default harden step allows every image prefix, so this keeps its
// raw → sanitize → harden pipeline and changes one option. A blocked image
// becomes an "[Image blocked: alt]" badge. data: images were already
// blocked by the sanitize step; the app's image and SVG cards don't render
// through markdown. Links are unchanged.
//
// Rehype order: raw → sanitize → harden → rehypeTranscriptMath →
// [rehypePluginInlineDecorators] → rehypeGluePunctuation. Inline math is
// rendered by KaTeX first so inline decorators can match atomic inline
// formulas (including hybrid terms like `$H^+$-pump`), and punctuation glue
// runs last over inline code, inline KaTeX, and compact math decorators.
const [hardenPlugin, hardenOptions] = defaultRehypePlugins.harden as [unknown, Record<string, unknown>];
const baseRehypePlugins = [
  ...Object.values({
    ...defaultRehypePlugins,
    harden: [hardenPlugin, { ...hardenOptions, allowedImagePrefixes: [] }],
  }),
  rehypeTranscriptMath,
];
export const streamdownRehypePlugins = [
  ...baseRehypePlugins,
  rehypeGluePunctuation,
] as NonNullable<StreamdownProps["rehypePlugins"]>;

/** Bounded (<= 4) scope-keyed rehype pipelines so Streamdown's ProcessorCache
 * stays small while reading live decorators via the module-level active source. */
export const scopedRehypePlugins: Record<
  PluginInlineDecoratorScope,
  NonNullable<StreamdownProps["rehypePlugins"]>
> = {
  "teaching:settled": [
    ...baseRehypePlugins,
    [rehypePluginInlineDecorators, { scope: "teaching:settled" }],
    rehypeGluePunctuation,
  ] as NonNullable<StreamdownProps["rehypePlugins"]>,
  "teaching:prompt": [
    ...baseRehypePlugins,
    [rehypePluginInlineDecorators, { scope: "teaching:prompt" }],
    rehypeGluePunctuation,
  ] as NonNullable<StreamdownProps["rehypePlugins"]>,
  "practice:settled": [
    ...baseRehypePlugins,
    [rehypePluginInlineDecorators, { scope: "practice:settled" }],
    rehypeGluePunctuation,
  ] as NonNullable<StreamdownProps["rehypePlugins"]>,
  "practice:prompt": [
    ...baseRehypePlugins,
    [rehypePluginInlineDecorators, { scope: "practice:prompt" }],
    rehypeGluePunctuation,
  ] as NonNullable<StreamdownProps["rehypePlugins"]>,
};

const noopSubscribe = () => () => {};
const zeroRevision = () => 0;

export const MessageResponse = memo(
  ({ className, children, streaming = false, mode, parseIncompleteMarkdown, decorationScope, ...props }: MessageResponseProps) => {
    const renderMode = mode ?? (streaming || props.isAnimating ? "streaming" : "static");
    const repair = parseIncompleteMarkdown ?? (renderMode === "streaming");
    // Streamdown's memo compares mode, but not parseIncompleteMarkdown.
    // Explicit repair overrides can change even with identical text/mode.
    const repairKey = parseIncompleteMarkdown === undefined ? "default" : String(parseIncompleteMarkdown);
    const manager = usePluginManager();
    const decorate = renderMode === "static" && decorationScope !== undefined;
    const decoratorRevision = useSyncExternalStore(
      decorate
        ? (manager ? manager.subscribeInlineDecorators : subscribeActiveInlineDecoratorSource)
        : noopSubscribe,
      decorate
        ? (manager ? manager.getInlineDecoratorRevision : getActiveInlineDecoratorSourceVersion)
        : zeroRevision,
      zeroRevision,
    );
    const streamdownKey =
      renderMode === "static"
        ? `${repairKey}:${decorationScope ?? "none"}:${manager ? "m" : "s"}:${decoratorRevision}`
        : `${repairKey}:streaming`;
    // Legacy backslash delimiters are converted in a single linear scan;
    // native dollar math passes through to Streamdown unchanged. Incomplete
    // legacy spans are left for a later render when their closer arrives.
    const content =
      typeof children === "string"
        ? transformMathDelimiters(children)
        : children;

    return (
      <Streamdown
        key={streamdownKey}
        className={cn(
          // Source Sans 3 + emphasis-color tokens on every markdown surface
          // (labels stay JetBrains Mono). Unlayered plain CSS wins over text-sm.
          "lh-prose size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
          className
        )}
        components={mdComponents}
        plugins={messageStreamdownPlugins}
        rehypePlugins={decorate ? scopedRehypePlugins[decorationScope] : streamdownRehypePlugins}
        remend={streamdownRemend}
        mode={renderMode}
        parseIncompleteMarkdown={repair}
        {...props}
      >
        {content}
      </Streamdown>
    );
  }
);

MessageResponse.displayName = "MessageResponse";

/** Recovery is a tool-text presentation concern, not a shape/answer-data
 * transform. Completed tool text shares MessageResponse's static default,
 * without applying tool-specific source recovery to ordinary prose. */
export function ToolContentResponse({ children, ...props }: MessageResponseProps) {
  return (
    <MessageResponse {...props}>
      {typeof children === "string" ? repairMathForDisplay(children) : children}
    </MessageResponse>
  );
}

export type MessageToolbarProps = ComponentProps<"div">;

export const MessageToolbar = ({
  className,
  children,
  ...props
}: MessageToolbarProps) => (
  <div
    className={cn(
      "mt-4 flex w-full items-center justify-between gap-4",
      className
    )}
    {...props}
  >
    {children}
  </div>
);
