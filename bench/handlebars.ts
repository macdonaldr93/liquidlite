import Handlebars from 'handlebars';

/**
 * A Handlebars environment with helpers standing in for the Liquid filters
 * and comparisons the fixtures use. Each helper gives the same answer as its
 * Liquid filter for the fixtures' data, so the templates print the same text.
 */
export const handlebars = Handlebars.create();

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}
function num(value: unknown): number {
  return Number(value);
}

/** Repeats until nothing changes, so `<<b>b>` can't leave a tag behind. */
function stripTags(html: string): string {
  let previous;
  let result = html;
  do {
    previous = result;
    result = result.replaceAll(/<[^>]*>/g, '');
  } while (result !== previous);
  return result;
}

interface Line {
  price: number;
  quantity: number;
  weight: number;
}

interface Order {
  lines: Line[];
  free_shipping_over: number;
  shipping_method?: string;
  tax_percent: number;
}

const SHIPPING: Partial<Record<string, number>> = {
  express: 2500,
  standard: 900,
};

// Handlebars has no assign or capture, so the order page's running totals
// are worked out here, the way a Handlebars app would prepare them.
function orderTotals(order: Order) {
  let subtotal = 0;
  let itemCount = 0;
  let heavy = false;
  for (const line of order.lines) {
    subtotal += line.price * line.quantity;
    itemCount += line.quantity;
    if (line.weight > 2000) heavy = true;
  }
  let shipping = 0;
  if (subtotal < order.free_shipping_over) {
    shipping = SHIPPING[order.shipping_method ?? ''] ?? 1500;
  }
  if (heavy) shipping += 1200;
  const tax = Math.floor(((subtotal + shipping) * order.tax_percent) / 100);
  return {
    subtotal,
    item_count: itemCount,
    shipping,
    tax,
    total: subtotal + shipping + tax,
  };
}

// Every helper is also passed Handlebars' options object last; these take
// only the arguments before it.
handlebars.registerHelper({
  eq: (a: unknown, b: unknown) => a === b,
  ne: (a: unknown, b: unknown) => a !== b,
  lt: (a: unknown, b: unknown) => num(a) < num(b),
  gt: (a: unknown, b: unknown) => num(a) > num(b),
  gte: (a: unknown, b: unknown) => num(a) >= num(b),
  or: (a: unknown, b: unknown) => Boolean(a) || Boolean(b),
  plus: (a: unknown, b: unknown) => num(a) + num(b),
  minus: (a: unknown, b: unknown) => num(a) - num(b),
  times: (a: unknown, b: unknown) => num(a) * num(b),
  divided_by: (a: unknown, b: unknown) => Math.floor(num(a) / num(b)),
  default: (value: unknown, fallback: unknown) =>
    value === undefined || value === null || value === false || value === ''
      ? fallback
      : value,
  downcase: (value: unknown) => text(value).toLowerCase(),
  upcase: (value: unknown) => text(value).toUpperCase(),
  capitalize: (value: unknown) => {
    const s = text(value);
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  },
  truncate: (value: unknown, length: unknown) => {
    const s = text(value);
    return s.length <= num(length) ? s : `${s.slice(0, num(length) - 3)}...`;
  },
  truncatewords: (value: unknown, count: unknown) => {
    const words = text(value).trim().split(/\s+/);
    return words.length <= num(count)
      ? text(value)
      : `${words.slice(0, num(count)).join(' ')}...`;
  },
  strip_html: (value: unknown) => stripTags(text(value)),
  first_word: (value: unknown) => text(value).split(' ')[0],
  order_totals: orderTotals,
});
