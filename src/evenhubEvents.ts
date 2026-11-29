import type { TouchEvent } from './types';

export interface EvenHubEventTypeValues {
  CLICK_EVENT: number;
  DOUBLE_CLICK_EVENT: number;
  SCROLL_TOP_EVENT: number;
  SCROLL_BOTTOM_EVENT: number;
  LONG_PRESS_EVENT: number;
}

/**
 * Normalizes EvenHub touch events across sysEvent and textEvent.
 * The protobuf omits eventType when it is zero (single click), so the
 * zero-value default must only be applied when an event envelope exists.
 */
export function normalizeEvenHubTouchEvent(
  event: any,
  eventTypes: EvenHubEventTypeValues,
): TouchEvent['type'] | null {
  if (!event || typeof event !== 'object') return null;

  const envelopes = [event.sysEvent, event.textEvent].filter(
    (envelope) => envelope && typeof envelope === 'object',
  );
  if (envelopes.length === 0) return null;

  const types = envelopes.map((envelope) =>
    typeof envelope.eventType === 'number' ? envelope.eventType : eventTypes.CLICK_EVENT,
  );

  // Explicit multi-action events take precedence over the zero-value click.
  if (types.includes(eventTypes.DOUBLE_CLICK_EVENT)) return 'doubleClick';
  if (types.includes(eventTypes.LONG_PRESS_EVENT)) return 'longPress';
  if (types.includes(eventTypes.SCROLL_TOP_EVENT)) return 'scrollTop';
  if (types.includes(eventTypes.SCROLL_BOTTOM_EVENT)) return 'scrollBottom';
  if (types.includes(eventTypes.CLICK_EVENT)) return 'click';
  return null;
}
