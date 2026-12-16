/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

export type GraphTaskState = 'proposed' | 'todo' | 'doing' | 'review' | 'done';

export type GraphOrientation = 'horizontal' | 'vertical';

export type GraphYoloMode = 'off' | 'yolo' | 'yolo_before';

export interface GraphGroupInput {
  readonly id: string;
  readonly name: string;
  readonly color?: string | undefined;
}

export interface GraphTaskInput {
  readonly id: string;
  readonly displayId?: string | undefined;
  readonly title: string;
  readonly state: GraphTaskState;
  readonly groupId: string | null;
  readonly deps: readonly string[];
  readonly manualOrder?: number | undefined;
  readonly manual_order?: number | undefined;
  readonly yoloMode?: GraphYoloMode | undefined;
  readonly yolo_mode?: GraphYoloMode | undefined;
}

export interface DoneStubInput {
  readonly key: string;
  readonly groupId: string | null;
  readonly ids: readonly string[];
  readonly folded: readonly string[];
  readonly open: boolean;
}

export interface GraphLayoutOptions {
  readonly vertical?: boolean | undefined;
  readonly orientation?: GraphOrientation | undefined;
  readonly levelGap: number;
  readonly manual?: boolean | undefined;
  readonly manualMode?: boolean | undefined;
  readonly emptyLanes?: boolean | undefined;
  readonly stubs?: readonly DoneStubInput[] | undefined;
  readonly showDone?: boolean | undefined;
  readonly expandedDoneGroups?: ReadonlySet<string> | readonly string[] | undefined;
  readonly groupFilter?:
    | ReadonlySet<string | null>
    | readonly (string | null)[]
    | string
    | null
    | undefined;
  readonly focusedTaskId?: string | null | undefined;
  readonly allTasks?: readonly GraphTaskInput[] | undefined;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type CubicSegment = readonly [Point, Point, Point, Point];

export interface PlacedEdge {
  readonly from: string;
  readonly to: string;
  readonly implied?: boolean | undefined;
  readonly yolo?: boolean | undefined;
  readonly revealed?: boolean | undefined;
  readonly focused?: boolean | undefined;
  readonly segs: readonly CubicSegment[];
}

export interface PlacedLane {
  readonly id: string | null;
  readonly name: string;
  readonly color: string;
  readonly track: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly total: number;
  readonly done: number;
  readonly empty: boolean;
}

export interface PlacedStub extends DoneStubInput {
  readonly x: number;
  readonly y: number;
}

export interface GraphYoloSummary {
  readonly cover: ReadonlyMap<string, string>;
  readonly targets: readonly string[];
  readonly stopBefore: readonly string[];
  readonly upstream: readonly string[];
}

export interface GraphFocusSummary {
  readonly taskId: string;
  readonly upstream: ReadonlySet<string>;
  readonly downstream: ReadonlySet<string>;
}

export interface GraphLayoutResult {
  readonly pos: ReadonlyMap<string, Point>;
  readonly lanes: readonly PlacedLane[];
  readonly width: number;
  readonly height: number;
  readonly depsOf: ReadonlyMap<string, readonly string[]>;
  readonly vertical: boolean;
  readonly edges: readonly PlacedEdge[];
  readonly stubs: readonly PlacedStub[];
  readonly cross: number;
  readonly yolo?: GraphYoloSummary | undefined;
  readonly focus?: GraphFocusSummary | undefined;
}

export interface FoldDoneResult {
  readonly tasks: readonly GraphTaskInput[];
  readonly stubs: readonly DoneStubInput[];
}

export interface GraphLayoutMetricsDetail {
  readonly crossings: readonly (readonly [string, string])[];
  readonly behind: readonly {
    readonly from: string;
    readonly to: string;
    readonly cards: readonly string[];
  }[];
}

export interface GraphLayoutMetrics {
  readonly arrows: number;
  readonly crossings: number;
  readonly behind: number;
  readonly straight: number;
  readonly bends: number;
  readonly length: number;
  readonly space: number;
  readonly detail?: GraphLayoutMetricsDetail | undefined;
}

export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ReadableViewResult {
  readonly k: number;
  readonly x: number;
  readonly y: number;
}
