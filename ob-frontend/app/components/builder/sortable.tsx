// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";

import { cn } from "~/lib/utils";

/**
 * A sortable row with an explicit drag handle.
 *
 * The handle matters: these cards are full of text inputs, and making the whole
 * card draggable would swallow every attempt to select text inside one.
 * dnd-kit's keyboard sensor binds to the handle too, so reordering stays
 * reachable without a pointer.
 */
export function Sortable({
  id,
  data,
  handleLabel,
  className,
  children,
}: {
  id: string;
  data?: Record<string, unknown>;
  handleLabel: string;
  className?: string;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, data });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "relative z-10 opacity-60", className)}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={handleLabel}
          className="mt-2 cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
