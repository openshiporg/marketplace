import assert from 'node:assert/strict';
import test from 'node:test';
import { orderAheadFor, scheduledLabel } from '../lib/order-ahead.ts';

const settings = {
  timezone: 'America/New_York',
  estimatedPickup: '15-20 min',
  estimatedDelivery: '30-45 min',
  hours: {
    sunday: '10:00 AM - 9:00 PM', monday: '11:00 AM - 10:00 PM', tuesday: '11:00 AM - 10:00 PM',
    wednesday: '11:00 AM - 10:00 PM', thursday: '11:00 AM - 10:00 PM', friday: '11:00 AM - 11:00 PM', saturday: '10:00 AM - 11:00 PM',
  },
};

test('a closed restaurant offers times from its next opening plus prep time', () => {
  // Sunday 3:40 AM in New York.
  const now = new Date('2026-12-06T08:40:00Z');
  const ahead = orderAheadFor(settings, 'pickup', now);
  assert.equal(ahead.known, true);
  assert.equal(ahead.openNow, false);
  assert.equal(ahead.zoneLabel, 'EST');
  assert.deepEqual(ahead.slots[0], { value: '2026-12-06T15:30:00.000Z', label: '10:30 AM', day: 'Today' });
  // Last pickup today is before the 9:00 PM close; tomorrow starts after the 11:00 AM opening.
  const today = ahead.slots.filter(slot => slot.day === 'Today');
  assert.equal(today.at(-1)?.label, '8:45 PM');
  assert.equal(ahead.slots.find(slot => slot.day === 'Tomorrow')?.label, '11:30 AM');
});

test('an open restaurant is open now and its first time is after the prep time', () => {
  // Sunday 1:02 PM in New York.
  const ahead = orderAheadFor(settings, 'delivery', new Date('2026-12-06T18:02:00Z'));
  assert.equal(ahead.openNow, true);
  assert.equal(ahead.slots[0].label, '2:00 PM');
});

test('a restaurant without hours is not second-guessed', () => {
  assert.deepEqual(orderAheadFor({ timezone: 'America/New_York' }, 'pickup'), { known: false, openNow: true, slots: [], zoneLabel: '' });
});

test('a chosen time reads in restaurant time', () => {
  assert.equal(scheduledLabel('2026-12-06T15:30:00.000Z', 'America/New_York', new Date('2026-12-06T08:40:00Z')), 'Today 10:30 AM');
});
