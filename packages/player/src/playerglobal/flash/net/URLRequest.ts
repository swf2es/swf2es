// flash.net.URLRequest: a URL and how to ask for it, kept as fields, AIR's
// starting as URLRequestDefaults are when it is made.
import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../scripting.js";
import { defaultUserAgent, idleTimeout, requestDefaults } from "./URLRequestDefaults.js";

type Value = avm2.Value;

/** A request to load: refused as null, and then without a URL, as Flash refuses it (TypeError #2007). */
export function requestGiven(rt: avm2.Runtime, request: Value): avm2.AsObject {
  if (request === null || request === undefined) {
    throw rt.error("TypeError", 2007, "request");
  }

  if (request.$url === null || request.$url === undefined) {
    throw rt.error("TypeError", 2007, "url");
  }

  return request;
}

/** What a method may be made of: HTTP's token but for ' and ~, as Flash Player 32 and adl take each character. */
const METHOD = /^[\w!#$%&*+.^`-]+$/;

export function urlRequestNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class URLRequestNatives {
    declare $url: Value;
    declare $data: Value;
    declare $method: string | undefined;
    declare $contentType: Value;
    declare $headers: Value;
    declare $digest: Value;
    declare $followRedirects: boolean | undefined;
    declare $userAgent: Value;
    declare $manageCookies: boolean | undefined;
    declare $useCache: boolean | undefined;
    declare $cacheResponse: boolean | undefined;
    declare $idleTimeout: number | undefined;
    declare $authenticate: boolean | undefined;

    get url(): Value {
      return this.$url ?? null;
    }

    set url(v: Value) {
      this.$url = v === null || v === undefined ? null : String(v);
    }

    get data(): Value {
      return this.$data ?? null;
    }

    set data(v: Value) {
      this.$data = v;
    }

    get method(): string {
      return this.$method ?? "GET";
    }

    /** Flash Player takes GET and POST alone, each all upper or all lower case; AIR any method. */
    "flash.net:URLRequest::setMethod"(v: Value): void {
      if (v === null || v === undefined) {
        throw s.rt.error("TypeError", 2007, "method");
      }

      const method = s.rt.toString(v);
      if (!METHOD.test(method)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      if (!s.air && !/^(?:GET|get|POST|post)$/.test(method)) {
        throw s.rt.error("ArgumentError", 2008, "method");
      }

      this.$method = method;
    }

    get contentType(): Value {
      return this.$contentType ?? "application/x-www-form-urlencoded";
    }

    set contentType(v: Value) {
      this.$contentType = v;
    }

    get requestHeaders(): Value {
      if (!this.$headers) {
        this.$headers = s.rt.array([]);
      }

      return this.$headers;
    }

    "flash.net:URLRequest::setRequestHeaders"(v: Value): void {
      this.$headers = v;
    }

    get digest(): Value {
      return this.$digest ?? null;
    }

    set digest(v: Value) {
      this.$digest = v;
    }

    useRedirectedURL(): void {
      // Nothing redirects.
    }

    get followRedirects(): boolean {
      return this.$followRedirects ?? true;
    }

    set followRedirects(v: Value) {
      this.$followRedirects = !!v;
    }

    // Null is AIR's own agent, not the defaults'; "" stays.
    get userAgent(): Value {
      return this.$userAgent ?? defaultUserAgent(s);
    }

    set userAgent(v: Value) {
      this.$userAgent = v;
    }

    get manageCookies(): boolean {
      return this.$manageCookies ?? true;
    }

    set manageCookies(v: Value) {
      this.$manageCookies = !!v;
    }

    get useCache(): boolean {
      return this.$useCache ?? true;
    }

    set useCache(v: Value) {
      this.$useCache = !!v;
    }

    get cacheResponse(): boolean {
      return this.$cacheResponse ?? true;
    }

    set cacheResponse(v: Value) {
      this.$cacheResponse = !!v;
    }

    "flash.net:URLRequest::_SetIdleTimeout"(v: Value): void {
      this.$idleTimeout = idleTimeout(s, v);
    }

    get idleTimeout(): number {
      return this.$idleTimeout ?? 0;
    }

    get authenticate(): boolean {
      return this.$authenticate ?? true;
    }

    set authenticate(v: Value) {
      this.$authenticate = !!v;
    }
  }

  avm2.registerNativeClass(natives, "flash.net::URLRequest", URLRequestNatives);
  return natives;
}

export function urlRequestHooks(s: Scripting): Record<string, avm2.ClassHook> {
  return {
    "flash.net::URLRequest": {
      create: (traits) => {
        const o = Object.create(traits.proto);
        const d = requestDefaults(s);
        o.$followRedirects = d.followRedirects;
        o.$manageCookies = d.manageCookies;
        o.$authenticate = d.authenticate;
        o.$useCache = d.useCache;
        o.$cacheResponse = d.cacheResponse;
        o.$idleTimeout = d.idleTimeout;
        o.$userAgent = d.userAgent;
        return o;
      },
    },
  };
}
