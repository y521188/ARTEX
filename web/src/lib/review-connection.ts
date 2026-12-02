export function reviewEntryAfterLogin() {
  return localStorage.getItem("artex:review-onboarding-complete") === "1"
    ? "/function/tasks"
    : "/system/review-connection?welcome=1";
}
