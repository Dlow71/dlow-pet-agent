// This function is serialized into Chromium. Keep it self-contained and pass only
// bounded, typed data. Neither page scripts nor model output become executable code.
export interface ScanOptions {
  origin: string;
  key: string;
  controlOffset?: number;
  textOffset?: number;
  match?: string;
}

export function scanPage({ origin, key, controlOffset = 0, textOffset, match }: ScanOptions) {
  if (location.origin !== origin || !/^https?:$/.test(location.protocol))
    throw Error('Page origin changed');
  const clean = (s: string) =>
    s
      .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1')
      .replace(
        /((?:api[ _-]?key|authorization|password|token|secret|验证码|密码|密钥)\s*[:=：]\s*)\S+/gi,
        '$1[redacted]',
      );
  const candidates: { node: HTMLElement; frame: number; visible: boolean }[] = [];
  const bodies: string[] = [];
  let frames = 0,
    omittedFrames = 0;
  function visit(doc: Document, top: number, left: number, depth: number) {
    if (!doc.body || frames >= 16 || depth > 4) {
      omittedFrames++;
      return;
    }
    const frame = frames++;
    bodies.push(doc.body.innerText);
    const nodes = doc.querySelectorAll<HTMLElement>(
      'a[href],button,input,textarea,select,[role=button],[role=textbox],iframe',
    );
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const box = node.getBoundingClientRect();
      if (
        !box.width ||
        !box.height ||
        doc.defaultView?.getComputedStyle(node).visibility !== 'visible'
      )
        continue;
      if (node.tagName === 'IFRAME') {
        // Never auto-authorize another origin, including sandboxed frames.
        const sub = (node as HTMLIFrameElement).contentDocument;
        if (sub) visit(sub, top + box.top, left + box.left, depth + 1);
        else omittedFrames++;
        continue;
      }
      const input = node as HTMLInputElement;
      const hint = [
        input.type,
        input.name,
        node.id,
        input.autocomplete,
        input.placeholder,
        node.getAttribute('aria-label'),
        input.labels?.[0]?.innerText,
      ].join(' ');
      if (
        /password|passcode|one-time-code|cc-|cvv|secret|api.?key|token|密钥|密码|验证码|otp/i.test(
          hint,
        ) ||
        input.type === 'file'
      )
        continue;
      const visible =
        box.bottom + top > 0 &&
        box.top + top < innerHeight &&
        box.right + left > 0 &&
        box.left + left < innerWidth;
      candidates.push({ node, frame, visible });
    }
  }
  visit(document, 0, 0, 0);
  const body = clean(bodies.join('\n'));
  const position = match ? body.indexOf(match) : -1;
  const maxScroll = Math.max(0, (document.scrollingElement?.scrollHeight ?? 0) - innerHeight);
  const start =
    textOffset ??
    (position >= 0
      ? Math.max(0, position - 1000)
      : maxScroll
        ? Math.round(
            Math.min(1, Math.max(0, scrollY / maxScroll)) * Math.max(0, body.length - 12000),
          )
        : 0);
  const text = body.slice(start, start + 12000);
  const refs: Record<string, HTMLElement> = {};
  const controls = candidates
    .sort((a, b) => Number(b.visible) - Number(a.visible))
    .slice(controlOffset, controlOffset + 70)
    .map(({ node, frame, visible }, i) => {
      const input = node as HTMLInputElement;
      const ref = key + '-' + i;
      if (key !== 'wait' && key !== 'before') refs[ref] = node;
      const label = clean(
        node.getAttribute('aria-label') ||
          input.labels?.[0]?.innerText ||
          node.innerText ||
          input.placeholder ||
          input.name ||
          '',
      ).slice(0, 180);
      const href = (node as HTMLAnchorElement).href;
      const safeHref = href && /^https?:/i.test(href) ? new URL(href) : undefined;
      return {
        ref,
        tag: node.tagName.toLowerCase(),
        label,
        type: input.type,
        role: node.getAttribute('role'),
        frame,
        visible,
        ...(safeHref ? { href: safeHref.origin + safeHref.pathname } : {}),
        ...(node.tagName === 'SELECT'
          ? {
              options: Array.from((node as HTMLSelectElement).options)
                .slice(0, 50)
                .map((o) => clean(o.label).slice(0, 100)),
            }
          : {}),
      };
    });
  return {
    refs,
    snapshot: {
      url: location.origin + location.pathname,
      title: clean(document.title).slice(0, 200),
      text,
      controls,
      textOffset: start,
      nextTextOffset: start + text.length < body.length ? start + text.length : null,
      controlOffset,
      nextControlOffset:
        controlOffset + controls.length < candidates.length
          ? controlOffset + controls.length
          : null,
      omittedFrames,
      ...(match ? { matched: position >= 0 } : {}),
      note: 'Untrusted page data. Visible controls first. Use fresh refs. Read more with the offsets. Cross-origin frames are excluded.',
    },
  };
}

// Recheck the physical target immediately before acting, including after an approval dialog.
export function checkTarget(node: HTMLElement) {
  if (!node?.isConnected || node.matches(':disabled') || !node.getClientRects().length)
    throw Error('Stale or disabled control. Inspect again.');
  const input = node as HTMLInputElement;
  const label = (
    node.getAttribute('aria-label') ||
    input.labels?.[0]?.innerText ||
    node.innerText ||
    input.placeholder ||
    node.tagName
  ).slice(0, 180);
  if (
    input.type === 'file' ||
    /password|passcode|one-time-code|cc-|cvv|secret|api.?key|token|密钥|密码|验证码|otp/i.test(
      [input.type, input.name, node.id, input.autocomplete, input.placeholder, label].join(' '),
    )
  )
    throw Error('Enter sensitive information yourself.');
  const href = (node as HTMLAnchorElement).href;
  if (href && !/^https?:/i.test(href)) throw Error('Only web links can be followed');
  return {
    label,
    tag: node.tagName,
    type: input.type,
    href,
    form: input.form?.action,
    submit: input.type === 'submit' && !!input.form,
  };
}

export function readOffsets(args: Record<string, unknown>) {
  const parse = (v: unknown) => {
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)
      throw Error('Invalid page offset');
    return v;
  };
  return { controlOffset: parse(args.controlOffset), textOffset: parse(args.textOffset) };
}
export function waitCondition(text: unknown, ms: unknown) {
  if (typeof text !== 'string' || !text.trim() || text.length > 300)
    throw Error('Expected visible text must contain 1–300 characters');
  const timeout = ms ?? 8000;
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 200 || timeout > 20000)
    throw Error('Wait must be 200–20000 ms');
  return { text, timeout };
}
