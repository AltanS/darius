// Wire types of the durable socket wire, version 1. They follow WIRE.md section 4 shape for shape.
// A local copy: the SDK stays free of the collie/ import chain, which a published package could not carry.
export const PROTOCOL_RANGE = { min: 1, max: 1 };
/** The icon names the phone knows (WIRE.md section 4, `PaneAction`). Any other name draws no icon. */
export const ACTION_ICONS = ["play", "pause", "check", "x", "refresh", "archive", "flag", "star", "send", "note", "search", "more"];
