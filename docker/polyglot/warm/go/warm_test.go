package warm

import (
	"fmt"
	"strings"
	"testing"
)

func TestWarm(t *testing.T) {
	if strings.ToUpper(fmt.Sprint("a")) != "A" {
		t.Fatal("no")
	}
}
