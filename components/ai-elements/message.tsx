"use client";

import { transcriptMath } from "@/components/transcript-math";
import { cn } from "@/lib/utils";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";

import type { ComponentProps, HTMLAttributes } from "react";
import type { LhViewMessage } from "@/src/core";
import { memo } from "react";
import remarkBreaks from "remark-breaks";
import {
  defaultRehypePlugins,
  Streamdown,
  type PluginConfig,
  type StreamdownProps,
} from "streamdown";
import { mdComponents } from "@/components/md-blocks";
import { repairMathForDisplay, transformMathDelimiters } from "@/src/core/math";
import { rehypeGluePunctuation } from "@/components/md-nobreak";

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

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

// The cast covers a type-only skew: @streamdown/code ships shiki@3 types, streamdown expects shiki@4.
// remark-breaks goes in remarkPluginsAfter because the `remarkPlugins` prop would replace
// Streamdown's defaults (GFM, code-fence meta). Mermaid fences are rendered by md-blocks instead.
export const streamdownPlugins = {
  cjk: {
    ...cjk,
    remarkPluginsAfter: [...cjk.remarkPluginsAfter, remarkBreaks],
  },
  code,
  math: transcriptMath,
} as unknown as PluginConfig;

// Remend's incomplete-HTML repair mistakes `<b` in `$a<b$` for a tag and deletes the rest.
export const streamdownRemend = { htmlTags: false };

// Model output must not load remote images: ![x](https://host/?d=...) leaks data with no click.
// Punctuation glue runs after harden (so its class survives) and before rehype-katex.
const [hardenPlugin, hardenOptions] = defaultRehypePlugins.harden as [unknown, Record<string, unknown>];
export const streamdownRehypePlugins = [
  ...Object.values({
    ...defaultRehypePlugins,
    harden: [hardenPlugin, { ...hardenOptions, allowedImagePrefixes: [] }],
  }),
  rehypeGluePunctuation,
] as NonNullable<StreamdownProps["rehypePlugins"]>;

export const MessageResponse = memo(
  ({ className, children, ...props }: MessageResponseProps) => {
    // Converts legacy \(...\)/\[...\] delimiters; an unclosed span waits for a later render.
    const content =
      typeof children === "string"
        ? transformMathDelimiters(children)
        : children;

    return (
      <Streamdown
        className={cn(
          // lh-prose is unlayered CSS, so it wins over text-sm.
          "lh-prose size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
          className
        )}
        components={mdComponents}
        plugins={streamdownPlugins}
        rehypePlugins={streamdownRehypePlugins}
        remend={streamdownRemend}
        {...props}
      >
        {content}
      </Streamdown>
    );
  },
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";

export function ToolContentResponse({ children, ...props }: MessageResponseProps) {
  return (
    <MessageResponse {...props}>
      {typeof children === "string" ? repairMathForDisplay(children) : children}
    </MessageResponse>
  );
}
