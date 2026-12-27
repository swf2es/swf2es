// String: `this` is the string.

import type { Value } from "../descriptors.js";
import type { ClassHook } from "../hooks.js";
import { lowerCase, upperCase } from "./case.js";
import { AS3, conversion, type Natives, plain } from "./define.js";
import { compile, matchArray, replacement as replacementOf } from "./regexp.js";

/** Flash resolves a negative end (start + length) from the string's end. */
function substr(s: string, start: number, length: number): string {
  if (!(length < 0)) {
    return s.substr(start, length);
  }

  const offset = Math.trunc(start) || 0;
  const at = offset < 0 ? Math.max(0, s.length + offset) : Math.min(offset, s.length);
  const end = at + Math.trunc(length);
  return end < 0 ? s.slice(at, end) : "";
}

/** What a pattern has that may match nothing, or be empty itself; one without always takes a character. */
const MAYBE_EMPTY = /[*?{|^$]|\\[bB]|\(\)|^$/;

/**
 * As RegExpObject::split: a pattern's first empty match ends it, with the
 * rest of the string as the last part, where JavaScript goes on a
 * character further. Only one of no source at all takes the string apart,
 * into its characters, a surrogate pair one of them. The limit is looked
 * at after a match's groups, so where they reach it one part more follows.
 */
function splitByRegExp(s: string, re: RegExp, source: string, limit: number): Value[] {
  if (limit === 0) {
    return [];
  }

  if (source === "") {
    return [...s].slice(0, limit);
  }

  // JavaScript's own is twice as fast, and the same where nothing of the above can be.
  if (!MAYBE_EMPTY.test(re.source) && (limit === 0xffffffff || !re.source.includes("("))) {
    return s.split(re, limit);
  }

  const every = re.global ? re : new RegExp(re.source, `${re.flags}g`);
  const lastIndex = every.lastIndex;
  const parts: Value[] = [];
  let at = 0;
  for (;;) {
    every.lastIndex = at;
    const match = every.exec(s);
    if (match === null || match[0] === "") {
      break;
    }

    parts.push(s.slice(at, match.index));
    if (parts.length >= limit) {
      break;
    }

    for (let i = 1; i < match.length; i++) {
      parts.push(match[i]);
      if (parts.length >= limit) {
        break;
      }
    }

    at = match.index + match[0].length;
  }

  every.lastIndex = lastIndex;
  if (parts.length < limit) {
    parts.push(s.slice(at));
  }

  return parts;
}

export const stringNatives: Natives = {
  "String#get:length": plain(function (this: string) {
    return this.length;
  }),
  [`String.${AS3}::fromCharCode`]:
    (rt) =>
    (...codes: Value[]) => {
      return String.fromCharCode(...codes.map((c) => rt.toUint(c) & 0xffff));
    },
  [`String#${AS3}::charAt`]: (rt) =>
    function (this: string, i: Value = 0) {
      return this.charAt(rt.toNumber(i));
    },
  [`String#${AS3}::charCodeAt`]: (rt) =>
    function (this: string, i: Value = 0) {
      return this.charCodeAt(rt.toNumber(i));
    },
  [`String#${AS3}::indexOf`]: (rt) =>
    function (this: string, s: Value = "undefined", i: Value = 0) {
      const at = rt.toNumber(i);
      return s === null ? -1 : this.indexOf(rt.toString(s), at);
    },
  [`String#${AS3}::lastIndexOf`]: (rt) =>
    function (this: string, s: Value = "undefined", i: Value = 0x7fffffff) {
      // As String::lastIndexOf, from INTCLAMP: from before the start nothing matches.
      const at = rt.toNumber(i);
      return at <= -1 || s === null ? -1 : this.lastIndexOf(rt.toString(s), at);
    },
  [`String#${AS3}::localeCompare`]: (rt) =>
    function (this: string, other: Value) {
      // As String::Compare: the first difference of their character codes,
      // else which is longer.
      const o = rt.toString(other);
      const n = Math.min(this.length, o.length);
      for (let i = 0; i < n; i++) {
        const d = this.charCodeAt(i) - o.charCodeAt(i);
        if (d) {
          return d;
        }
      }

      return Math.sign(this.length - o.length);
    },
  [`String#${AS3}::slice`]: (rt) =>
    function (this: string, start: Value = 0, end: Value = 0x7fffffff) {
      return this.slice(rt.toNumber(start), rt.toNumber(end));
    },
  [`String#${AS3}::substring`]: (rt) =>
    function (this: string, start: Value = 0, end: Value = 0x7fffffff) {
      return this.substring(rt.toNumber(start), rt.toNumber(end));
    },
  [`String#${AS3}::substr`]: (rt) =>
    function (this: string, start: Value = 0, length: Value = 0x7fffffff) {
      return substr(this, rt.toNumber(start), rt.toNumber(length));
    },
  [`String#${AS3}::toLowerCase`]: plain(function (this: string) {
    return lowerCase(this);
  }),
  [`String#${AS3}::toUpperCase`]: plain(function (this: string) {
    return upperCase(this);
  }),
  // null is no "null" here, but no string at all, in no other.
  "String#String::_indexOf": plain(function (this: string, s: string | null, i = 0) {
    return s === null ? -1 : this.indexOf(s, i);
  }),
  "String#String::_lastIndexOf": plain(function (this: string, s: string | null, i = 0x7fffffff) {
    return i < 0 || s === null ? -1 : this.lastIndexOf(s, i);
  }),
  "String#String::_slice": plain(function (this: string, start = 0, end = 0x7fffffff) {
    return this.slice(start, end);
  }),
  "String#String::_substring": plain(function (this: string, start = 0, end = 0x7fffffff) {
    return this.substring(start, end);
  }),
  "String#String::_substr": plain(function (this: string, start = 0, length = 0x7fffffff) {
    return substr(this, start, length);
  }),
  "String.String::_replace": (rt) => (s: string, pattern: Value, replacement: Value) => {
    const p = pattern?.$re instanceof RegExp ? pattern.$re : rt.toString(pattern);
    // As RegExpObject::replace, which neither reads nor writes lastIndex: a
    // global pattern matches from the start, and its lastIndex is what it
    // was, or what a replacement function made it. JavaScript's sets it to
    // 0 as it matches, all of it before the first call of the function,
    // and a pattern that is not global it leaves alone.
    const global = p instanceof RegExp && p.global;
    const lastIndex = global ? p.lastIndex : 0;
    if (replacement !== null && typeof replacement === "object" && replacement.$f) {
      let first = global;
      // The function gets the match, its groups, its position and the string.
      const result = s.replace(p, (...a: Value[]) => {
        if (first) {
          first = false;
          (p as RegExp).lastIndex = lastIndex;
        }

        const args = typeof a[a.length - 1] === "object" ? a.slice(0, -1) : a;
        return rt.toString(rt.callValue(replacement, null, args, null));
      });
      if (first) {
        (p as RegExp).lastIndex = lastIndex;
      }

      return result;
    }

    const text = rt.toString(replacement);
    const result = s.replace(p, p instanceof RegExp ? replacementOf(p, text) : text);
    if (global) {
      (p as RegExp).lastIndex = lastIndex;
    }

    return result;
  },
  // A string pattern is a RegExp's, as avmplus makes one of it.
  "String.String::_search": (rt) => (s: string, pattern: Value) =>
    s.search(pattern?.$re instanceof RegExp ? pattern.$re : compile(rt.toString(pattern), "")),
  "String.String::_match": (rt) => (s: string, pattern: Value) => {
    const source: string = pattern?.$source ?? rt.toString(pattern);
    const re: RegExp = pattern?.$re ?? compile(source, "");
    if (!re.global) {
      const m = s.match(re);
      return m ? matchArray(rt, m, source) : null;
    }

    // As RegExpObject::match: each match from where the last ended, until
    // one fails or is empty, so none is an empty Array; lastIndex is then
    // where the last try ended, 0 for a failed one, one on if it was there.
    const old = re.lastIndex;
    const found: Value[] = [];
    let at = 0;
    for (;;) {
      re.lastIndex = at;
      const m = re.exec(s);
      const last = at;
      at = m ? m.index + m[0].length : 0;
      if (!m || at === last) {
        break;
      }

      // A capture named length can truncate the match array before slot 0 is read.
      if (m.groups && "length" in m.groups) {
        found.push(rt.getProperty(matchArray(rt, m, source), rt.publicName(0)));
      } else {
        found.push(m[0]);
      }
    }

    re.lastIndex = at === old ? at + 1 : at;
    return rt.array(found);
  },
  "String.String::_split": (rt) => (s: string, delimiter: Value, limit: number) => {
    // The empty string splits to itself, whatever the delimiter, as avmplus has it.
    if (s === "") {
      return rt.array(limit === 0 ? [] : [""]);
    }

    if (delimiter?.$re instanceof RegExp) {
      return rt.array(splitByRegExp(s, delimiter.$re, delimiter.$source, limit));
    }

    const parts = s.split(rt.toString(delimiter));
    return rt.array(limit >= 0 && limit < parts.length ? parts.slice(0, limit) : parts);
  },
};

export const stringHooks: Record<string, ClassHook> = {
  String: conversion((rt, args) => (args.length ? rt.toString(args[0]) : "")),
};
