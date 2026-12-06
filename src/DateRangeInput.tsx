import { forwardRef, useCallback, useMemo, useState } from 'react';
import type { Locale } from 'date-fns';
import type {
  Boundary,
  DateRange,
  DateRangeInputProps,
  RefusalReason,
  Shortcut,
} from './types';
import { useDateRangeInput } from './hooks/useDateRangeInput';
import { useDateParsing } from './hooks/useDateParsing';
import { isWithinBounds, isSingleDay, keepsOrder, swapIfNeeded } from './utils/dateRange';
import { carryTime, defaultBoundaryDate, withTimeOf } from './utils/time';
import { createDefaultShortcuts } from './utils/shortcuts';
import { mergeSlot } from './utils/mergeClassNames';
import { dateMatchModifiers } from 'react-day-picker';
import { Popover } from './components/Popover';
import { RangeCalendar } from './components/RangeCalendar';
import { DateInputField } from './components/DateInputField';
import { ShortcutsPanel } from './components/ShortcutsPanel';
import { TimePicker } from './components/TimePicker';

/** Resolves the `shortcuts` prop into a concrete list (or null when disabled). */
function resolveShortcuts(
  shortcuts: DateRangeInputProps['shortcuts'],
  locale?: Locale,
): Shortcut[] | null {
  if (!shortcuts) return null;
  // The locale decides where a week starts, so the built-in "this week"
  // agrees with the grid it is drawn beside rather than assuming Sunday.
  return shortcuts === true ? createDefaultShortcuts(new Date(), locale) : shortcuts;
}

/**
 * Blueprint-style date range input, themed through `--drp-*` tokens with
 * per-slot class overrides as the escape hatch.
 *
 * `forwardRef` rather than a plain `ref` prop: React 19 accepts `ref` as an
 * ordinary prop but React 18 does not, and the package supports both.
 */
export const DateRangeInput = forwardRef<HTMLDivElement, DateRangeInputProps>(
  function DateRangeInput(props, ref) {
    const {
      value, defaultValue, onChange,
      formatDate, parseDate, datePattern, locale,
      minDate, maxDate, disabledDays, allowSingleDayRange,
      numberOfMonths = 2,
      linkedNavigation = true,
      shortcuts, timePrecision, showArrowButtons = true,
      closeOnSelection = false,
      open: openProp, defaultOpen = false, onOpenChange,
      disabled, readOnly, invalid, placeholder, label, separator = '—',
      inputProps, onRefusalChange,
      classNames, container,
      className, ...rest
    } = props;

    // Same controlled/uncontrolled shape as the range value: `open` drives it
    // when given, otherwise internal state does, and onOpenChange fires either
    // way so a host can react without taking ownership.
    const [internalOpen, setInternalOpen] = useState(defaultOpen);
    const isOpenControlled = openProp !== undefined;
    const open = isOpenControlled ? openProp : internalOpen;

    const setOpen = useCallback(
      (next: boolean) => {
        if (!isOpenControlled) setInternalOpen(next);
        onOpenChange?.(next);
      },
      [isOpenControlled, onOpenChange],
    );

    const state = useDateRangeInput({ value, defaultValue, onChange });
    const parsing = useDateParsing({
      formatDate,
      parseDate,
      datePattern,
      locale,
      timePrecision,
    });
    const presets = useMemo(() => resolveShortcuts(shortcuts, locale), [shortcuts, locale]);

    // The gate both text fields commit through. Order is part of it: a date that
    // would put the end before its start is refused and the field marks itself
    // invalid, the same way an out-of-bounds date does.
    const validateBoundary = useCallback(
      (boundary: Boundary, date: Date): RefusalReason | null => {
        if (!isWithinBounds(date, minDate, maxDate, timePrecision)) return 'range';
        if (disabledDays && dateMatchModifiers(date, disabledDays)) return 'range';
        return keepsOrder(boundary, date, state.range) ? null : 'order';
      },
      [minDate, maxDate, disabledDays, timePrecision, state.range],
    );

    // rdp v9 starts a range as { from: A, to: A }, so the first click already
    // produces a single-day range. Closing on that would end the interaction
    // before the second date could be picked — and under allowSingleDayRange,
    // which calls a single day complete, it made a two-day range unreachable by
    // mouse entirely. So closeOnSelection waits for two different days.
    // A single-day range is still a valid value; it is just never a signal that
    // the user is finished, because only they know that.
    const closeIfComplete = (range: DateRange) => {
      const bothSet = range[0] != null && range[1] != null;
      if (closeOnSelection && bothSet && !isSingleDay(range)) setOpen(false);
    };

    // The grid hands over its days at midnight. Under a time precision that
    // would wipe a clock the user had already dialled in, so each end keeps the
    // one it has and a fresh end opens or closes its day instead.
    //
    // One click can land both ends on the same day — clicking the day a boundary
    // already sits on does exactly that — and the clocks carried there were
    // inherited rather than chosen: a start carrying 18:00 beside an end
    // carrying 09:00 reverses the range. Ordering what a click inherited is
    // better than refusing the click, which is why the gate the fields go
    // through does not apply here.
    const handleCalendarChange = (range: DateRange) => {
      const bounds = { minDate, maxDate };
      const next: DateRange = timePrecision
        ? swapIfNeeded([
            range[0] && carryTime('start', range[0], state.range[0], bounds),
            range[1] && carryTime('end', range[1], state.range[1], bounds),
          ])
        : range;
      state.setRange(next);
      closeIfComplete(next);
    };

    // A shortcut is concrete on both ends by definition — "today" means the
    // whole of today — so the times it computed stand as they are.
    const handleShortcutSelect = (range: DateRange) => {
      state.setRange(range);
      closeIfComplete(range);
    };

    // The time picker reports a clock, not a moment: which day that clock lands
    // on is a question about the range, so it is answered here. A boundary that
    // already has a day keeps it; one that does not is given the day it would
    // most likely have meant — see `defaultBoundaryDate`.
    //
    // Reports whether the clock was taken. A refused one has to snap the field
    // back rather than leave it showing a number nothing accepted.
    const handleTimeChange = (boundary: Boundary, clock: Date): boolean => {
      const [start, end] = state.range;
      const own = boundary === 'start' ? start : end;
      const other = boundary === 'start' ? end : start;
      const day = own ?? defaultBoundaryDate(boundary, other, allowSingleDayRange);
      const next = withTimeOf(day, clock);
      if (!keepsOrder(boundary, next, state.range)) return false;
      // The clock decides a moment, so minDate/maxDate apply to it too. Without
      // this the day was inside the bound and the time inside that day was not
      // checked at all — a "no earlier than now" deadline accepted midnight.
      if (!isWithinBounds(next, minDate, maxDate, timePrecision)) return false;
      state.setBoundary(boundary, next);
      return true;
    };

    // Lets a day typed on its own keep the clock already on that boundary,
    // rather than silently resetting it to midnight.
    const missingTimeFor = (b: Boundary) =>
      timePrecision
        ? (d: Date) =>
            carryTime(b, d, state.range[b === 'start' ? 0 : 1], { minDate, maxDate })
        : undefined;

    const inputGroup = (
      <div
        className={[
          mergeSlot('inputGroup', classNames),
          invalid && mergeSlot('inputGroupInvalid', classNames),
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <DateInputField
          value={state.range[0]}
          parsing={parsing}
          onCommit={(d) => state.setBoundary('start', d)}
          onFocus={() => !readOnly && setOpen(true)}
          placeholder={placeholder?.start}
          label={label?.start}
          disabled={disabled}
          readOnly={readOnly}
          invalid={invalid}
          validate={(d) => validateBoundary('start', d)}
          onRefusalChange={(reason) => onRefusalChange?.('start', reason)}
          attributes={inputProps?.start}
          applyMissingTime={missingTimeFor('start')}
          sideSlot="inputStart"
          classNames={classNames}
        />
        {separator !== null && separator !== undefined && (
          <span className={mergeSlot('separator', classNames)}>{separator}</span>
        )}
        <DateInputField
          value={state.range[1]}
          parsing={parsing}
          onCommit={(d) => state.setBoundary('end', d)}
          onFocus={() => !readOnly && setOpen(true)}
          placeholder={placeholder?.end}
          label={label?.end}
          disabled={disabled}
          readOnly={readOnly}
          invalid={invalid}
          validate={(d) => validateBoundary('end', d)}
          onRefusalChange={(reason) => onRefusalChange?.('end', reason)}
          attributes={inputProps?.end}
          applyMissingTime={missingTimeFor('end')}
          sideSlot="inputEnd"
          classNames={classNames}
        />
      </div>
    );

    return (
      <div ref={ref} className={mergeSlot('root', classNames, className)} {...rest}>
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger={inputGroup}
          className={mergeSlot('popover', classNames)}
          container={container}
          disableClickToggle
        >
          <div className={mergeSlot('panel', classNames)}>
            {presets && (
              <ShortcutsPanel
                shortcuts={presets}
                value={state.range}
                onSelect={handleShortcutSelect}
                classNames={classNames}
              />
            )}
            <div>
              <RangeCalendar
                value={state.range}
                onChange={handleCalendarChange}
                numberOfMonths={numberOfMonths}
                linked={linkedNavigation}
                minDate={minDate}
                maxDate={maxDate}
                disabledDays={disabledDays}
                locale={locale}
                classNames={classNames}
              />
              {timePrecision && (
                <div className={mergeSlot('timePickers', classNames)}>
                  <TimePicker
                    boundary="start"
                    value={state.range[0]}
                    precision={timePrecision}
                    onChange={(d) => handleTimeChange('start', d)}
                    disabled={disabled}
                    showArrowButtons={showArrowButtons}
                    classNames={classNames}
                  />
                  <TimePicker
                    boundary="end"
                    value={state.range[1]}
                    precision={timePrecision}
                    onChange={(d) => handleTimeChange('end', d)}
                    disabled={disabled}
                    showArrowButtons={showArrowButtons}
                    classNames={classNames}
                  />
                </div>
              )}
            </div>
          </div>
        </Popover>
      </div>
    );
  },
);
