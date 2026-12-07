#!/usr/bin/env bats

# Integration tests for the chatgptresponses script (OpenAI Responses API).
# Real API calls, so these cost a little money and are run occasionally (see README.md).
# Input files live in the current directory.

bats_require_minimum_version 1.5.0

TEST_BREW_PREFIX="$(brew --prefix)"
load "${TEST_BREW_PREFIX}/lib/bats-support/load.bash"
load "${TEST_BREW_PREFIX}/lib/bats-assert/load.bash"

@test "Simple Answer" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS where are the united nations head quarters
  assert_output --partial "New York"
}

@test "Image Analysis" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -i testpic.jpg what is this
  assert_output --partial "hammer"
}

@test "Tool use from JSON" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -tf duplicate.json duplicate foo
  assert_output --regexp "foo.*foo"
  [[ $stderr =~ "Calling tool duplicate" ]]
}

@test "Tool use from Shell Script" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -ts duplicate.sh duplicate bar
  assert_output --regexp "bar.*bar"
  [[ $stderr =~ "Calling tool duplicate" ]]
}

@test "JSON output with simple schema" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -ra 'name, age int, height number: height in meters' Franz is 8 years and 1 meter 20 cm tall

  expected='{"name":"Franz","age":8,"height":1.2}'
  diff <(echo "$expected" | jq -S .) <(echo "$output" | jq -S .) || {
    echo "Expected JSON and actual JSON differ:"
    diff <(echo "$expected" | jq -S .) <(echo "$output" | jq -S .)
    exit 1
  }
}

@test "Fastest model responds" {
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -mf -v reply just ok
  [[ $stderr =~ '"model": "gpt-6-luna"' ]]
  assert_output --regexp "[Oo][Kk]"
}

@test "Sessionless multi-turn conversation preserves context" {
  tmp=$(mktemp -d)
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -cf "$tmp/conv.json" remember that the magic word is zephyr
  assert_success
  run -0 --separate-stderr chatgptresponses $CHATGPT_TEST_ARGS -cf "$tmp/conv.json" what was the magic word reply with just that word
  assert_output --regexp "zephyr"
  rm -rf "$tmp"
}
