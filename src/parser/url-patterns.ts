export interface UrlPattern {
  name: string;
  kind: "place" | "dir";
  pathRegex: RegExp;
  pinCoordRegex?: RegExp;
  placeIdRegex?: RegExp;
  dirRouteDataRegex?: RegExp;
  dirWaypointSplitRegex?: RegExp;
  dirWaypointCoordRegex?: RegExp;
}

/** Data-driven URL patterns. Edit this file when Google changes its Maps URL format. */
export const URL_PATTERNS: UrlPattern[] = [
  {
    name: "google-maps-place",
    kind: "place",
    pathRegex: /^\/maps\/place\/([^/]+)/,
    pinCoordRegex: /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    placeIdRegex: /!1s(0x[0-9a-fA-F]+:0x[0-9a-fA-F]+)/,
  },
  {
    name: "google-maps-dir",
    kind: "dir",
    pathRegex: /^\/maps\/dir\/(.+?)(?:\/@[^/]+|\/data=|$)/,
    dirRouteDataRegex: /!4m\d+!4m\d+(.+?)(?:!3e\d+|$)/,
    dirWaypointSplitRegex: /(?=!1m(?!1!1s)\d+)/,
    dirWaypointCoordRegex: /!2m2!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/,
    placeIdRegex: /!1s(0x[0-9a-fA-F]+:0x[0-9a-fA-F]+)/,
  },
];

export const QUERY_COORD_REGEX = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;
