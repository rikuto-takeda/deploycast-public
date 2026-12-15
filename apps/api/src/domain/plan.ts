/**
 * 有料機能（要件定義書 §8）。原則：自分のデータからの予測は無料、みんなのデータからの予測は有料。
 * 課金の仕組みはまだない。users.plan を運営者が手で変えるか、PAID_FEATURES_FOR_ALL を on にして全員に開く
 */
import { first } from "../db.ts";

export async function hasPaidFeatures(env: Env, userId: string): Promise<boolean> {
  if (env.PAID_FEATURES_FOR_ALL === "on") return true;
  return (await first<{ plan: string }>(env.DB, "SELECT plan FROM users WHERE id = ?", userId))?.plan === "pro";
}
