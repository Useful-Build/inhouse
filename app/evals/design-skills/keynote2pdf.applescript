on run argv
  set f to POSIX file (item 1 of argv)
  tell application "Keynote"
    activate
    open f
    repeat 120 times
      if (count of documents) > 0 then exit repeat
      delay 0.5
    end repeat
    set d to front document
    export d to (POSIX file (item 2 of argv)) as PDF
    close d saving no
  end tell
end run
