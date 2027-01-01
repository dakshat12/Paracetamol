import { useEffect } from 'react';
import { useAppSettings } from '../../context/AppSettingsContext';
import { translateUiText } from '../../i18n/translateUi';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA']);
const TRANSLATABLE_ATTRS = ['placeholder', 'aria-label', 'title'] as const;

const originalTextMap = new WeakMap<Text, string>();
const originalAttrMap = new WeakMap<Element, Partial<Record<(typeof TRANSLATABLE_ATTRS)[number], string>>>();

function isInsideSkippedElement(node: Node): boolean {
  let el: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (el) {
    if (SKIP_TAGS.has(el.tagName) || el.getAttribute('data-no-translate') === 'true') {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function processTextNode(node: Text, language: string) {
  if (isInsideSkippedElement(node)) return;
  const current = node.nodeValue ?? '';
  if (!current.trim()) return;

  if (!originalTextMap.has(node)) {
    originalTextMap.set(node, current);
  }
  const source = originalTextMap.get(node) ?? current;

  if (language !== 'hi' && language !== 'mr') {
    if (current !== source) {
      node.nodeValue = source;
    }
    return;
  }

  const translated = translateUiText(source, language);
  if (translated !== current) {
    node.nodeValue = translated;
  }
}

function processElementAttrs(el: Element, language: string) {
  if (SKIP_TAGS.has(el.tagName) && el.tagName !== 'TEXTAREA') return;
  if (el.getAttribute('data-no-translate') === 'true') return;

  let stored = originalAttrMap.get(el);
  for (const attr of TRANSLATABLE_ATTRS) {
    const val = el.getAttribute(attr);
    if (val === null || !val.trim()) continue;
    if (!stored) {
      stored = {};
      originalAttrMap.set(el, stored);
    }
    if (stored[attr] === undefined) {
      stored[attr] = val;
    }
    const source = stored[attr]!;
    if (language !== 'hi' && language !== 'mr') {
      if (val !== source) el.setAttribute(attr, source);
    } else {
      const translated = translateUiText(source, language);
      if (translated !== val) el.setAttribute(attr, translated);
    }
  }
}

function walkAndTranslate(root: Node, language: string) {
  if (root.nodeType === Node.TEXT_NODE) {
    processTextNode(root as Text, language);
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE) {
    processElementAttrs(root as Element, language);
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let cur: Node | null = walker.nextNode();
  while (cur) {
    if (cur.nodeType === Node.TEXT_NODE) {
      processTextNode(cur as Text, language);
    } else if (cur.nodeType === Node.ELEMENT_NODE) {
      processElementAttrs(cur as Element, language);
    }
    cur = walker.nextNode();
  }
}

let hasTranslatedNonEnglish = false;

/**
 * Instant, zero-reload reactive translation bridge backed exclusively by the
 * pre-written Hindi and Marathi dictionaries in frontend/src/i18n/.
 * Preserves original English text so switching EN <-> HI <-> MR updates the
 * entire active page immediately without reloading.
 *
 * Performance: when the app is in English and has not been translated away from
 * English, skip DOM walking and MutationObserver completely so typing and list
 * renders incur zero observer overhead.
 */
export function UiLanguageBridge() {
  const { language } = useAppSettings();

  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;

    const needsTranslation = language === 'hi' || language === 'mr';
    if (!needsTranslation && !hasTranslatedNonEnglish) {
      return;
    }

    if (needsTranslation) {
      hasTranslatedNonEnglish = true;
    }

    let isApplying = false;

    const apply = (target: Node = root) => {
      if (isApplying) return;
      isApplying = true;
      try {
        walkAndTranslate(target, language);
      } finally {
        isApplying = false;
      }
    };

    apply(root);

    // After restoring English, no ongoing MutationObserver is needed
    if (!needsTranslation) {
      hasTranslatedNonEnglish = false;
      return;
    }

    const observer = new MutationObserver((mutations) => {
      if (isApplying) return;
      isApplying = true;
      try {
        for (const m of mutations) {
          if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
            const textNode = m.target as Text;
            // React updated a dynamic text node with fresh English content -> refresh source cache
            const fresh = textNode.nodeValue ?? '';
            if (!/[\u0900-\u097F]/.test(fresh)) {
              originalTextMap.set(textNode, fresh);
            }
            processTextNode(textNode, language);
          } else if (m.type === 'attributes' && m.target.nodeType === Node.ELEMENT_NODE && m.attributeName) {
            const el = m.target as Element;
            const attr = m.attributeName as (typeof TRANSLATABLE_ATTRS)[number];
            const fresh = el.getAttribute(attr);
            if (fresh !== null && !/[\u0900-\u097F]/.test(fresh)) {
              const stored = originalAttrMap.get(el) ?? {};
              stored[attr] = fresh;
              originalAttrMap.set(el, stored);
            }
            processElementAttrs(el, language);
          } else if (m.type === 'childList') {
            for (const added of m.addedNodes) {
              walkAndTranslate(added, language);
            }
          }
        }
      } finally {
        isApplying = false;
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRS],
    });

    return () => observer.disconnect();
  }, [language]);

  return null;
}
