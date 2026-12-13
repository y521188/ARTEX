package agent

import "testing"

func TestValidateLocalAppFindingRequiresTagsAndHash(t *testing.T) {
	evidence := "command: Get-FileHash app.exe\noutput: sha256 seen\nsha256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
	if err := ValidateLocalAppFinding("S", "code-level", "not-reproduced", evidence); err != nil {
		t.Fatal(err)
	}
	if err := ValidateLocalAppFinding("S", "reproduced", "not-reproduced", evidence); err == nil {
		t.Fatal("reproduced confidence must not pair with a not-reproduced verdict")
	}
	if err := ValidateLocalAppFinding("S", "code-level", "reproduced", evidence); err == nil {
		t.Fatal("a reproduced verdict requires confidence reproduced")
	}
	if err := ValidateLocalAppFinding("S", "code-level", "not-reproduced", "command: dir\noutput: empty\n"); err == nil {
		t.Fatal("missing hash must be rejected")
	}
}

func TestValidateLocalAppReportRequiresScopeVerdictAndHash(t *testing.T) {
	report := "## Scope statement\nInstall directory only.\n未复现\nsha256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
	if err := ValidateLocalAppReport(report); err != nil {
		t.Fatal(err)
	}
	if err := ValidateLocalAppReport("未复现\nsha256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"); err == nil {
		t.Fatal("missing scope statement must be rejected")
	}
}

func TestNormalizeHumanBlock(t *testing.T) {
	got, err := NormalizeHumanBlock(" start the app ", " send the screenshot ", "d")
	if err != nil {
		t.Fatal(err)
	}
	if got.Ask != "start the app" || got.Expect != "send the screenshot" || got.Surface != "D" {
		t.Fatalf("normalized = %+v", got)
	}
	if _, err := NormalizeHumanBlock("", "screenshot", ""); err == nil {
		t.Fatal("empty ask must be rejected")
	}
	if _, err := NormalizeHumanBlock("do it", "screenshot", "Z"); err == nil {
		t.Fatal("unknown surface must be rejected")
	}
}
