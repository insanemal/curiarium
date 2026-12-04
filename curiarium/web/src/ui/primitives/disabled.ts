/**
 * A control that cannot act must SAY why it cannot act.
 *
 * This is a product rule, not a styling detail (DESIGN-SYSTEM §6.1 and §8: a
 * disabled control gets `surface-sunken`/`text-subtle`, never an opacity trick,
 * and it carries an adjacent reason or a `title`). So the rule is structural:
 *
 * - `disabled` is the literal `true`, so a bare boolean expression cannot be
 *   passed - `disabled={someCondition}` does not compile, and the author has to
 *   write down which condition and what it means to the user.
 * - `reason` is required in exactly that branch and forbidden (`never`) in the
 *   other one, so a reason cannot be dropped and an enabled control cannot
 *   carry a stale one.
 *
 * A prop that is only documented does not bite; this union makes `tsc` the gate.
 * `loading` is deliberately NOT part of this type: a busy control keeps its
 * label and needs no explanation, and the components that accept both (`Button`,
 * `Toggle`, `Radio`) exclude the two by type.
 */
export type DisabledProps = { disabled?: false; reason?: never } | { disabled: true; reason: string };

/**
 * The one way to build the disabled half: a non-empty reason disables the
 * control, an absent/blank one leaves it enabled. Call sites therefore read
 * `{...disabledWithReason(condition ? "Why not" : null)}` instead of choosing a
 * boolean, and the reason is never an afterthought.
 */
export function disabledWithReason(reason: string | null | undefined): DisabledProps {
  const trimmed = reason?.trim();
  if (trimmed) return { disabled: true, reason: trimmed };
  return { disabled: false };
}
