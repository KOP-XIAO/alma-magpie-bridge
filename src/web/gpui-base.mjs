import { div, h_flex, makeInputBuilder, v_flex } from "./gpui-kit.mjs";

export { h_flex, v_flex };

// Native browser CSS overflow-y-scrollbar handles scrollbars visually;
// returning an invisible pointer-transparent spacer keeps declarative Scrollbar calls harmless.
function makeScrollbarSpacer() {
  const el = div();
  el.__vnodeData.className = "gpui-scrollbar";
  el.__vnodeData.style.pointerEvents = "none";
  return el;
}

export const Scrollbar = {
  vertical() {
    return makeScrollbarSpacer();
  },
  horizontal() {
    return makeScrollbarSpacer();
  },
};

export const ScrollHandle = {
  new() {
    return {
      __scrollHandle: true,
      _el: null,
      offset() {
        return { x: this._el?.scrollLeft || 0, y: this._el?.scrollTop || 0 };
      },
      content_size() {
        return { width: this._el?.scrollWidth || 0, height: this._el?.scrollHeight || 0 };
      },
      viewport_size() {
        return { width: this._el?.clientWidth || 0, height: this._el?.clientHeight || 0 };
      },
      scroll_to_item() {},
      release() {
        this._el = null;
        return true;
      },
    };
  },
};

export const InputState = {
  new(opts = {}) {
    let text = String(opts?.value ?? "");
    const placeholder = String(opts?.placeholder ?? "");
    let focused = false;
    let released = false;
    let masked = Boolean(opts?.masked);
    let sel = { start: text.length, end: text.length };
    const listeners = new Map();

    const ensureLive = (op) => {
      if (released) throw new Error(`InputState.${op}() called after release()`);
    };

    const fire = (ev, payload = {}, cxArg = undefined) => {
      for (const fn of [...(listeners.get(ev) || [])]) {
        fn(payload, cxArg);
      }
    };

    const state = {
      __inputState: true,
      placeholder,
      _domInput: null,
      _wantFocus: false,
      get _masked() { return masked; },
      value() {
        ensureLive("value");
        return text;
      },
      content() {
        ensureLive("content");
        return { text, tokens: [] };
      },
      tokens() {
        ensureLive("tokens");
        return [];
      },
      selected_range() {
        ensureLive("selected_range");
        return { ...sel };
      },
      set_selected_range(r) {
        ensureLive("set_selected_range");
        sel = { start: Number(r?.start || 0), end: Number(r?.end || 0) };
      },
      set_value(next, cxArg) {
        ensureLive("set_value");
        text = typeof next === "string" ? next : String(next?.text ?? "");
        sel = { start: text.length, end: text.length };
        if (state._domInput && state._domInput.value !== text) {
          state._domInput.value = text;
        }
        if (cxArg !== undefined) fire("change", { value: text }, cxArg);
      },
      replace(chunk, cxArg) {
        ensureLive("replace");
        text = text.slice(0, sel.start) + String(chunk ?? "") + text.slice(sel.end);
        sel = { start: text.length, end: text.length };
        if (state._domInput && state._domInput.value !== text) {
          state._domInput.value = text;
        }
        if (cxArg !== undefined) fire("change", { value: text }, cxArg);
      },
      on(event, handler) {
        ensureLive("on");
        if (typeof handler !== "function") return false;
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(handler);
        return true;
      },
      emit(event, payload = {}, cxArg = undefined) {
        ensureLive("emit");
        fire(event, payload, cxArg);
      },
      focus(cxArg) {
        ensureLive("focus");
        const alreadyFocused = focused;
        focused = true;
        if (state._domInput) {
          state._wantFocus = false;
          try { state._domInput.focus?.({ preventScroll: true }); } catch (_) {
            try { state._domInput.focus?.(); } catch (_) {}
          }
        } else {
          state._wantFocus = true;
        }
        if (!alreadyFocused || cxArg !== undefined) {
          fire("focus", {}, cxArg);
        }
      },
      blur(cxArg) {
        ensureLive("blur");
        state._wantFocus = false;
        if (state._domInput) {
          try { state._domInput.blur?.(); } catch (_) {}
        }
        if (focused) {
          focused = false;
          fire("blur", {}, cxArg);
        }
      },
      is_focused() {
        ensureLive("is_focused");
        return focused;
      },
      set_masked(v) {
        ensureLive("set_masked");
        masked = Boolean(v);
        if (state._domInput) {
          state._domInput.type = masked ? "password" : "text";
        }
      },
      set_loading() { ensureLive("set_loading"); },
      set_step() { ensureLive("set_step"); },
      set_min() { ensureLive("set_min"); },
      set_max() { ensureLive("set_max"); },
      _setFromDom(val, cxArg) {
        if (released) return;
        const next = String(val ?? "");
        text = next;
        sel = { start: next.length, end: next.length };
        fire("change", { value: text }, cxArg);
      },
      _setFocusedFromDom(isOn, cxArg) {
        if (released) return;
        const next = Boolean(isOn);
        if (next === focused) return;
        focused = next;
        if (!next) state._wantFocus = false;
        fire(next ? "focus" : "blur", {}, cxArg);
      },
      release() {
        if (released) return false;
        released = true;
        focused = false;
        state._wantFocus = false;
        state._domInput = null;
        listeners.clear();
        return true;
      },
    };
    return state;
  },
};

export const Input = {
  new(state) {
    if (!state || typeof state.value !== "function") {
      throw new TypeError("Input.new(state) requires a valid InputState");
    }
    return makeInputBuilder(state);
  },
};
