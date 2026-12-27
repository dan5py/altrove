#!/bin/bash
# Runs on a free station while the user's computer is connected to it, over the standard input and output.
# Adding a project to a machine in T3 Code runs `git clone` there. A `git` placed before the real one hands that clone to
# the computer, which starts a job in the same folder. T3 shows the clone as running until the job is ready.
set -u
box=/tmp/altrove-clone-$$ shim=$HOME/.local/bin/git

if [ -e "$shim" ] && ! grep -qs '^# listener [0-9]*$' "$shim"; then
  echo "This station has its own $shim" >&2; exit 1
fi

# Without a computer that listens, T3 clones as on any other machine. With several computers, the last one to connect puts
# its own `git` there, and only that one gets the clones: each has a box of its own.
# One at a time, or the one that leaves could take away the `git` of the one that arrives.
alone() { ( flock 9; "$@" ) 9>/tmp/altrove-clone.lock; }
take_git() { ! grep -qsx "# listener $$" "$shim" || rm -f "$shim"; }
trap 'alone take_git; rm -rf $box "$shim.$$"' EXIT
trap exit HUP TERM

# Of a listener that was killed, with the same number.
rm -rf $box

mkdir -p "${shim%/*}"
put_git() {
cat >"$shim.$$" <<'SHIM'
#!/bin/bash
# listener LISTENER
# Agents and terminals get the real Git: only a clone started by T3 itself has these arguments and this parent.
[[ $# = 5 && "$1 $2 $3" = 'clone --progress --' && $(</proc/$PPID/comm) = t3 ]] || exec /usr/bin/git "$@"

box=/tmp/altrove-clone-LISTENER
fail() { echo "$1" >&2; exit 1; }

# Outlives the box, but not a reset of the station.
touch $box-seen

# At once and complete, because T3 can stop this program at any moment. The listener removes the box when the computer is
# done, which can be later than T3: a cancelled clone has a job to undo.
mkdir $box.$$; echo $$ >$box.$$/pid
jq -cn --arg url "$4" --arg folder "$PWD/$5" --argjson pid $$ --argjson listener LISTENER '$ARGS.named' >$box.$$/request
mv -T $box.$$ $box 2>/dev/null || { rm -rf $box.$$; fail 'This station is still busy with another clone. Retry in a few seconds'; }

for ((i = 0; ; i++)); do
  if [ -f $box/result ]; then
    { read -r code; text=$(cat); } <$box/result
    echo $$ >$box-taken
    [ "$code" = 0 ] || fail "$text"
    exit 0
  fi
  [ -d $box ] && kill -0 LISTENER 2>/dev/null || fail 'Lost the connection with your computer. Check that it is on, then retry'
  ((i != 50)) || [ -f $box/accepted ] || fail 'Your computer is not responding. Check that it is on, then retry'
  # T3 shows what follows the comma, and calls the clone stalled after 20 seconds without a line.
  ((i % 25)) || printf 'Receiving objects:   0%% (0/1), waiting for your computer\r' >&2
  sleep 0.2
done
SHIM
sed -i "s/LISTENER/$$/g" "$shim.$$"; chmod +x "$shim.$$"; mv "$shim.$$" "$shim"
}
alone put_git

heard=$SECONDS asked=
while :; do
  # Waits without starting a process. The computer writes a line every few seconds: a lost connection can look open.
  read -r -t 0.3 line; code=$?
  if ((code == 0)); then
    heard=$SECONDS
    # The one in use was of another computer, which is gone.
    [ -e "$shim" ] || alone put_git
    case $line in
      accepted) touch $box/accepted ;;
      next) rm -rf $box; asked= ;;
    esac
  elif ((code <= 128 || SECONDS - heard > 40)); then
    exit
  fi

  if [ -z "$asked" ] && [ -f $box/request ]; then
    read -r asked <$box/pid
    cat $box/request
  elif [ "$asked" ] && [ "$asked" != gone ] && ! kill -0 "$asked" 2>/dev/null; then
    # Answered, or cancelled in T3.
    asked=gone
    echo gone
  fi
done
