/**
 * 一句话记录：输入「奶茶一杯」「跑步 30 分钟」，停顿后估算热量并预览记下后的余额，回车记入指定日期（默认今天）。
 * 热量依次取常吃记忆 → AI 估算；估算失败或不满意时直接改数字，改过的数字会被记住。
 * 页面与首页卡片共用。
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Footprints, SendHorizontal, Sparkles, UtensilsCrossed } from "lucide-react";
import { Button, IconButton, Spinner, cn, toast } from "@tau/ui";
import { useI18n } from "@tau/plugins";
import { aiErrorKey, isAIAvailable, needsSetup } from "../ai";
import { dateKey, timeKey } from "../data/model";
import { fromMemory, type Draft } from "../data/parse";
import { WEIGHT_KEY, useRuntime } from "../runtime";
import { messages, type MessageKey } from "../i18n";
import { FOOD_COLOR, MOVE_COLOR, dayLabel } from "./bits";
import { useFoods } from "./queries";

const DEBOUNCE = 700;

export function QuickLog({
  remaining,
  kg,
  hasProfile,
  examples = [],
  autoFocus,
  date,
}: {
  /** 当前余额；没填身体数据时为 null，只显示热量 */
  remaining: number | null;
  kg: number | null;
  hasProfile: boolean;
  examples?: readonly string[];
  autoFocus?: boolean;
  /** 历史补录日期；缺省仍在提交时取当前本地日期 */
  date?: string;
}) {
  const { data, ai, context, estimates } = useRuntime();
  const aiAvailable = isAIAvailable(context.ai);
  const { t } = useI18n(messages);
  const client = useQueryClient();
  const foods = useFoods();
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [kcalText, setKcalText] = useState("");
  const [estimating, setEstimating] = useState(false);
  const [error, setError] = useState<{ key: MessageKey; setup: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);

  // 文字变化后先本地分类、查记忆；停顿后才请求 AI
  useEffect(() => {
    requestRef.current?.abort();
    setError(null);
    setEstimating(false);
    const base = text.trim() ? fromMemory(text, foods.data ?? {}) : null;
    setDraft(base);
    setKcalText(base?.kcal != null ? String(base.kcal) : "");
    if (!aiAvailable || !base || base.kcal != null) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const timer = window.setTimeout(() => {
      setEstimating(true);
      ai
        .estimate(base, kg, controller.signal)
        .then(estimate => {
          if (controller.signal.aborted || context.signal.aborted) return;
          const next: Draft = {
            ...base,
            kind: estimate.kind,
            minutes: estimate.kind === "move" ? estimate.minutes || base.minutes || 30 : 0,
            kcal: estimate.kcal,
            source: "ai",
          };
          setDraft(next);
          setKcalText(String(estimate.kcal));
        })
        .catch(err => {
          if (controller.signal.aborted) return;
          const key = aiErrorKey(err);
          if (key) setError({ key, setup: needsSetup(err) });
        })
        .finally(() => {
          if (!controller.signal.aborted) setEstimating(false);
        });
    }, DEBOUNCE);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, foods.data, ai, kg, context.signal]);

  const kcal = kcalText.trim() === "" ? null : Math.max(0, Math.round(Number(kcalText)));
  const valid = draft != null && kcal != null && Number.isFinite(kcal);
  // 还没有热量也可以记：先以「估算中」记下，后台补上
  const canSubmit = draft != null && (valid || kcalText.trim() === "");
  const after = valid && remaining != null ? remaining + (draft.kind === "move" ? kcal : -kcal) : null;

  const submit = async () => {
    if (!draft || !canSubmit || saving) return;
    setSaving(true);
    requestRef.current?.abort();
    try {
      const now = new Date();
      const entry = await data.addEntry({
        date: date ?? dateKey(now),
        time: timeKey(now),
        kind: draft.kind,
        text: draft.text,
        kcal: valid ? kcal : 0,
        minutes: draft.kind === "move" ? draft.minutes : 0,
        estimate: valid || !aiAvailable ? "ready" : "pending",
      });
      if (valid && draft.kind === "food" && (draft.source !== "memory" || kcal !== draft.kcal))
        await data.rememberFood(draft.text, kcal);
      if (!valid && aiAvailable) void estimates.enqueue(entry);
      if (context.signal.aborted) return;
      const saved = date
        ? t("ql.savedBackfill", { day: dayLabel(t, date), text: draft.text })
        : t("ql.saved", { text: draft.text });
      toast.success(valid || !aiAvailable ? saved : `${saved}${t("ql.pendingSuffix")}`);
      setText("");
      await client.invalidateQueries({ queryKey: WEIGHT_KEY });
      inputRef.current?.focus();
    } catch {
      toast.error(t("common.logFailed"));
    } finally {
      setSaving(false);
    }
  };

  const isMove = draft?.kind === "move";
  return (
    <div className="wt:flex wt:flex-col wt:gap-2.5">
      <div className="wt:bg-hover wt:focus-within:bg-surface wt:flex wt:h-10 wt:items-center wt:gap-2 wt:rounded-[12px] wt:pr-1.5 wt:pl-3 wt:transition-[box-shadow,background] wt:duration-150 wt:ease-tau-out wt:focus-within:shadow-[inset_0_0_0_1.5px_var(--tau-accent)]">
        <input
          ref={inputRef}
          value={text}
          autoFocus={autoFocus}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            } else if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
          placeholder={date ? t("ql.placeholderBackfill") : t("ql.placeholder")}
          aria-label={date ? t("ql.ariaBackfill", { day: dayLabel(t, date) }) : t("ql.aria")}
          className="wt:text-tau-body wt:placeholder:text-ink-3 wt:min-w-0 wt:flex-1 wt:bg-transparent wt:outline-none"
        />
        <IconButton aria-label={t("common.saveEntry")} disabled={!canSubmit || saving} onClick={() => void submit()}>
          {saving ? <Spinner /> : <SendHorizontal className="wt:size-[15px]" strokeWidth={1.75} />}
        </IconButton>
      </div>

      {draft && (
        <div className="wt:bg-hover wt:flex wt:flex-col wt:gap-1.5 wt:rounded-[12px] wt:px-3 wt:py-2.5 wt:text-[12.5px]">
          <div className="wt:flex wt:items-center wt:gap-2">
            <span
              className="wt:grid wt:size-5 wt:shrink-0 wt:place-items-center wt:rounded-full"
              style={{
                background: `color-mix(in srgb, ${isMove ? MOVE_COLOR : FOOD_COLOR} 16%, transparent)`,
                color: isMove ? MOVE_COLOR : FOOD_COLOR,
              }}
            >
              {isMove ? (
                <Footprints className="wt:size-[11px]" strokeWidth={2.2} />
              ) : (
                <UtensilsCrossed className="wt:size-[11px]" strokeWidth={2.2} />
              )}
            </span>
            <span className="wt:min-w-0 wt:flex-1 wt:truncate">
              {isMove ? (
                <>
                  {draft.text} · {t("wt.minutes", { count: draft.minutes })}
                </>
              ) : (
                draft.text
              )}
            </span>
            {estimating ? (
              <span className="wt:text-ink-3 wt:inline-flex wt:items-center wt:gap-1.5 wt:text-[11.5px]">
                <Spinner />
                {t("ql.estimating")}
              </span>
            ) : (
              <label className="wt:inline-flex wt:items-baseline wt:gap-1">
                <span className="wt:text-ink-3">{isMove ? t("ql.burnLabel") : "≈"}</span>
                <input
                  value={kcalText}
                  inputMode="numeric"
                  onChange={e => setKcalText(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
                  onKeyDown={e => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  placeholder="?"
                  aria-label={t("ql.kcalAria")}
                  className="wt:border-line-1 wt:focus:border-accent wt:w-[52px] wt:rounded-[6px] wt:border wt:bg-transparent wt:px-1.5 wt:text-right wt:font-semibold wt:tabular-nums wt:outline-none"
                />
                <span className="wt:text-ink-3">kcal</span>
              </label>
            )}
          </div>
          {error ? (
            <div className="wt:text-ink-2 wt:flex wt:items-center wt:gap-2 wt:text-[12px]">
              {t("ql.errorHint", { message: t(error.key) })}
              {error.setup && (
                <Button size="sm" variant="ghost" onClick={() => context.ai.openSettings()}>
                  {t("common.goSettings")}
                </Button>
              )}
            </div>
          ) : (
            valid && (
              <div className="wt:text-ink-2 wt:text-[12px]">
                {after != null ? (
                  <>
                    {after < 0 ? t("ql.afterOverPrefix") : t("ql.afterLeftPrefix")}{" "}
                    <b className={cn("wt:font-semibold wt:tabular-nums", after < 0 ? "wt:text-danger" : "wt:text-ink-1")}>
                      {Math.abs(after)}
                    </b>{" "}
                    kcal
                  </>
                ) : hasProfile ? null : (
                  t("ql.noProfileAfter")
                )}
                {!isMove && kcal > 0 && (
                  <span className="wt:text-ink-3">
                    {t("ql.walkEquivalent", { minutes: Math.round(kcal / 4) })}
                  </span>
                )}
                {draft.source === "ai" && (
                  <span className="wt:text-ink-3 wt:inline-flex wt:items-center wt:gap-0.5">
                    {" "}
                    · <Sparkles className="wt:size-[11px]" strokeWidth={1.75} />
                    {t("ql.aiEstimated")}
                  </span>
                )}
                {draft.source === "memory" && <span className="wt:text-ink-3">{t("ql.memoryValue")}</span>}
              </div>
            )
          )}
        </div>
      )}

      {!text && examples.length > 0 && (
        <div className="wt:flex wt:flex-wrap wt:gap-1.5">
          {examples.map(example => (
            <button
              key={example}
              type="button"
              onClick={() => {
                setText(example);
                inputRef.current?.focus();
              }}
              className="wt:text-ink-2 wt:hover:text-accent-text wt:h-6 wt:rounded-full wt:px-2.5 wt:text-[11.5px] wt:shadow-[inset_0_0_0_1px_var(--tau-line-1)] wt:hover:shadow-[inset_0_0_0_1px_var(--tau-accent)]"
            >
              {example}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

