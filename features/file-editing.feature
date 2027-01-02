Feature: Working on a file in the side pane
  As someone fixing what an agent wrote
  I want to type into a file beside the conversation, saved as I go
  So a small fix doesn't need another app, and nobody's work is lost

  Background:
    Given the app is connected to a runner with the demo threads

  # Code and plain text open with their own text up; the Swift app is frozen
  # and still opens them to read until the pencil.
  @file.editor
  Scenario: A text file opens ready to type in, and what's typed is saved by itself
    When I open the thread "Rebuild the three landing pages"
    And I open "logs/docs-build.txt" in the thread's folder in the pane
    Then the pane's file is being edited
    When I type "Fixed in 4b7d0a8." at the end of the pane's file
    Then the file "logs/docs-build.txt" on disk ends with "Fixed in 4b7d0a8."
    When I'm done editing the pane's file
    Then the pane's file can be edited
    And the pane shows a "text" page with the words "Fixed in 4b7d0a8."

  @file.editor @file.markdown
  Scenario: ⌘S saves at once, in a Markdown file's own text
    When I open the thread "Rebuild the three landing pages"
    And I click the highlight "copy-review.md"
    And I pick "markdown" from the pane's Markdown menu
    And I type "- Footer links checked." at the end of the pane's file, without waiting
    And I save the pane's file
    Then the file "docs/copy-review.md" on disk ends with "- Footer links checked."

  @file.conflict
  Scenario: A file changed on disk under unsaved typing asks which to keep, and Keep mine writes mine
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I keep mine in the pane
    Then the file "src/hero.ts" on disk ends with "// mine"

  @file.conflict
  Scenario: Taking the file's side shows what's on disk, and writes nothing
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I take the file's side in the pane
    Then the pane's file reads "// theirs"
    And the file "src/hero.ts" on disk ends with "// theirs"

  @file.conflict @folder.pathbar
  Scenario: A file waiting on that question stays open when I click a folder in its path bar
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I click "src" in the file's path bar
    Then the file "src/hero.ts" is open as a normal panel beside Highlights
    And the pane says "Changed on disk while you were editing."
    When I keep mine in the pane
    Then the file "src/hero.ts" on disk ends with "// mine"

  @file.conflict
  Scenario: Closing a file waiting on that question keeps it open to answer
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I close the "hero.ts" tab
    Then the file "src/hero.ts" is open as a normal panel beside Highlights
    And the pane says "Changed on disk while you were editing."
    When I take the file's side in the pane
    And I close the "hero.ts" tab
    Then no file or folder panel is open

  # The ✓ that comes with typing takes room from the tabs, which pushed this
  # one's × out of view (2 Jan 2027).
  @file.conflict @dock.bars
  Scenario: A file's tab keeps its × in a narrow window once I can type in it
    When the window is 1014 by 675 points
    And I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I close the "hero.ts" tab
    Then no file or folder panel is open

  @file.conflict
  Scenario: What I typed in a file waiting on that question is there when I come back to its thread
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I open the thread "Draft the release notes for 0.4"
    Then no file or folder panel is open
    When I open the thread "Rebuild the three landing pages"
    Then the pane says "Changed on disk while you were editing."
    When I keep mine in the pane
    Then the file "src/hero.ts" on disk ends with "// mine"

  # The first thread had it as a page, with no bar to answer and a tab that
  # came back each time it was closed.
  @file.conflict @file.markdown
  Scenario: A file two threads have open asks that question in both
    When I open the thread "Rebuild the three landing pages"
    And the thread "Draft the release notes for 0.4" works in the open thread's folder
    And I open "docs/copy-review.md" in the thread's folder in the pane
    Then the pane's Markdown menu says "preview"
    When I open the thread "Draft the release notes for 0.4"
    And I open "docs/copy-review.md" in the thread's folder in the pane
    And I pick "markdown" from the pane's Markdown menu
    And I type "- Mine." at the end of the pane's file, without waiting
    And "docs/copy-review.md" in the thread's folder is rewritten as "Theirs"
    Then the pane says "Changed on disk while you were editing."
    When I open the thread "Rebuild the three landing pages"
    Then the pane says "Changed on disk while you were editing."
    And the file "docs/copy-review.md" is open as a normal panel beside Highlights
    When I take the file's side in the pane
    And I close the file panel "docs/copy-review.md"
    Then no file or folder panel is open

  @file.conflict @file.host
  Scenario: Closing a moved file waiting on that question doesn't give it to the thread showing
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I move the file panel "src/hero.ts" to the bottom of the window
    And I open the thread "Draft the release notes for 0.4"
    And I close the file panel "src/hero.ts"
    Then the file panel "src/hero.ts" stays open across threads
    When I open the thread "Morning brief"
    Then the file panel "src/hero.ts" stays open across threads

  # Keep mine can't write over it, and the note says to leave it.
  @file.conflict @folder.pathbar
  Scenario: A file that can't take what I typed any more can be left for its folder
    When I open the thread "Rebuild the three landing pages"
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten in bytes that aren't text
    Then the pane says "Changed on disk while you were editing."
    When I keep mine in the pane
    Then the pane says "The file is no longer UTF-8 text, so what you typed can't be saved into it. Copy it out, or go Back to leave it."
    When I click "src" in the file's path bar
    Then the folder "src" is open as a normal panel beside Highlights

  @file.editor @file.markdown
  Scenario: Clicking a file that's gone from disk leaves what I've typed in it
    When I open the thread "Rebuild the three landing pages"
    And I click the highlight "copy-review.md"
    And I pick "markdown" from the pane's Markdown menu
    Then the pane's Markdown menu says "markdown"
    When the file "docs/copy-review.md" is taken out of the thread's folder
    Then the pane says "This file isn't there any more."
    When I type "- Typed since." at the end of the pane's file, without waiting
    And I click the highlight "copy-review.md" again
    Then a second later the pane still shows the words "- Typed since."

  @file.conflict
  Scenario: Deleting a thread lets go of what was typed in its files and not saved
    When I open the thread "Rebuild the three landing pages"
    And the thread "Draft the release notes for 0.4" works in the open thread's folder
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When I open the thread "Draft the release notes for 0.4"
    And the thread "Rebuild the three landing pages" is deleted elsewhere
    And I open "src/hero.ts" in the thread's folder in the pane
    Then the pane's file reads "// theirs"

  @file.conflict
  Scenario: Deleting the thread I'm in lets go of what was typed in its files once I leave it
    When I open the thread "Rebuild the three landing pages"
    And the thread "Draft the release notes for 0.4" works in the open thread's folder
    And I open "src/hero.ts" in the thread's folder in the pane
    And I start editing the pane's file
    And I type "// mine" at the end of the pane's file, without waiting
    And "src/hero.ts" in the thread's folder is rewritten as "// theirs"
    Then the pane says "Changed on disk while you were editing."
    When the thread "Rebuild the three landing pages" is deleted elsewhere
    And I open the thread "Draft the release notes for 0.4"
    And I open "src/hero.ts" in the thread's folder in the pane
    Then the pane's file reads "// theirs"

  # The mode picked last is Preview, as the second file left it: the first
  # went back to it, and what had just been typed there was lost.
  @file.editor @file.markdown
  Scenario: Clicking a file that's open already leaves it as it is, unsaved typing and all
    When I open the thread "Rebuild the three landing pages"
    And "docs/other.md" in the thread's folder is rewritten as "Another page"
    And I click the highlight "copy-review.md"
    And I pick "markdown" from the pane's Markdown menu
    Then the pane's Markdown menu says "markdown"
    When I open "docs/other.md" in the thread's folder in the pane
    Then the file "docs/other.md" is open as a normal panel beside Highlights
    When I pick "preview" from the pane's Markdown menu
    Then the pane's Markdown menu says "preview"
    When I bring the file panel "docs/copy-review.md" forward
    Then the file "docs/copy-review.md" is open as a normal panel beside Highlights
    And the pane's Markdown menu says "markdown"
    When I type "- Typed just now." at the end of the pane's file, without waiting
    And I click the highlight "copy-review.md" again
    Then the pane's Markdown menu says "markdown"
    And the pane shows a "text" page with the words "- Typed just now."
    And the file "docs/copy-review.md" on disk ends with "- Typed just now."

  @foundation.filewatch @file.textview
  Scenario: A file an agent rewrites shows its new words by itself
    When I open the thread "Rebuild the three landing pages"
    And I open "logs/docs-build.txt" in the thread's folder in the pane
    Then the pane shows a "text" page with the words "Could not resolve image"
    When "logs/docs-build.txt" in the thread's folder is rewritten as "Build passed in 9.8s."
    Then the pane shows a "text" page with the words "Build passed in 9.8s."

  @file.patch
  Scenario: A patch opens as changes, can be searched and can still be edited as raw text
    When I open the thread "Rebuild the three landing pages"
    And I write "review.patch" in the thread's folder with these lines
      """
      diff --git a/one.ts b/one.ts
      --- a/one.ts
      +++ b/one.ts
      @@ -8,2 +8,2 @@
       const kept = 1;
      -const previous = 2;
      +const updated = 3;
      --- a/two.md
      +++ b/two.md
      @@ -2 +2 @@
      -previous line
      +updated line
      """
    And I open "review.patch" in the thread's folder in the pane
    Then the pane shows a "patch" page with the words "updated line"
    When I fold "two.md" in the patch
    Then the patch hides "updated line"
    When I look for "previous" in the pane's file
    Then the find bar says "previous: 1 of 2"
    When I find the next match
    Then the find bar says "previous: 2 of 2"
    And the pane shows a "patch" page with the words "updated line"
    When I look for "kept" in the pane's file
    Then the find bar says "kept: 1 of 1"
    When I close the find bar
    And I start editing the pane's file
    Then the pane shows a "code" page with the words "@@ -8,2 +8,2 @@"
    When I'm done editing the pane's file
    Then the pane shows a "patch" page with the words "updated line"

  @file.patch
  Scenario: An unrecognised patch stays readable
    When I open the thread "Rebuild the three landing pages"
    And "notes.diff" in the thread's folder is rewritten as "not a diff"
    And I open "notes.diff" in the thread's folder in the pane
    Then the pane shows a "code" page with the words "not a diff"
