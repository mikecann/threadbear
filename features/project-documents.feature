Feature: A project's documents
  As someone who keeps plans and notes as Markdown in a project's folders
  I want to open and edit them from the project
  So I don't need a thread in that folder to get to them

  Background:
    Given the app is connected to a runner with the demo threads

  @projects.documents
  Scenario: Documents starts in docs, with the folders first and nothing that isn't a document
    Given the project "Photo sync" has the folder "app" holding "README.md, docs/setup.md, docs/part 10.md, docs/part 2.md, docs/guide/pairing.md, docs/photo.png, docs/.draft.md, docs/node_modules/left-pad/README.md"
    When I open "Photo sync"'s Documents from the sidebar
    Then the project's subview is "documents"
    And the Documents page is in "app/docs"
    And the Documents page lists "guide/, part 2.md, part 10.md, setup.md"

  @projects.documents
  Scenario: Into a folder and up again, as far as the project's own folder
    Given the project "Photo sync" has the folder "app" holding "README.md, docs/guide/pairing.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open guide" on the Documents page
    Then the Documents page is in "app/docs/guide"
    And the Documents page lists "pairing.md"
    When I press "Up to docs" on the Documents page
    Then the Documents page lists "guide/"
    And the Documents page says "No Markdown files here."
    When I press "Up to app" on the Documents page
    Then the Documents page is in "app"
    And the Documents page lists "docs/, README.md"
    And the Documents page has no way up

  # None of Photo sync's threads has a panel from it, so there is no thread for
  # the pane to borrow: the file opens without one.
  @projects.documents @file.markdown @file.editor
  Scenario: A document opens beside the list, and what's typed in its Markdown is saved
    Given the project "Photo sync" has the folder "app" holding "docs/setup.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I switch the document to "markdown"
    Then the document "app/docs/setup.md" is open beside the list as "markdown"
    When I type "Plug the phone in first." at the end of the document
    Then "app/docs/setup.md" on disk ends with "Plug the phone in first."
    When I switch the document to "preview"
    Then the document "app/docs/setup.md" is open beside the list as "preview"

  @projects.documents @folder.pathbar
  Scenario: A document's path bar opens its folder with no thread to borrow
    Given the project "Photo sync" has the folder "app" holding "docs/setup.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I click "docs" in the file's path bar
    Then the folder "app/docs" is open as a normal panel beside Highlights

  # The page borrows Walkies' panels from its newest thread, this one, whose
  # own open files are what it should come back with.
  @projects.documents @file.restore
  Scenario: A document opened from a project isn't remembered as one of its threads' files
    Given the project "Walkies" has the folder "app" holding "docs/setup.md"
    When I open the thread "Pick a colour for the new Share button"
    Then the pane shows Highlights
    When I open "Walkies"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When the app is quit and opened again
    And I open the thread "Pick a colour for the new Share button"
    Then the pane shows Highlights
    And no file or folder panel is open

  @projects.documents @dock.contexttabs @file.restore
  Scenario: A project's document and a thread's file each come back to their own, whichever I come from
    Given the project "Photo sync" has the folder "app" holding "docs/setup.md"
    When I open the thread "Rebuild the three landing pages"
    And I click the highlight "copy-review.md"
    Then the file "docs/copy-review.md" is open as a normal panel beside Highlights
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I open the thread "Rebuild the three landing pages"
    Then the file "docs/copy-review.md" is open as a normal panel beside Highlights
    When I open the thread "Draft the release notes for 0.4"
    Then no file or folder panel is open
    When I open "Photo sync"'s Documents from the sidebar
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When the app is quit and opened again
    And I open the thread "Rebuild the three landing pages"
    Then the pane is showing the file "docs/copy-review.md"

  @projects.documents @menu.view
  Scenario: A document put away with Hide Panels is there to show again after I've been to a thread
    Given the project "Photo sync" has the folder "app" holding "docs/setup.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I choose "Hide Panels" from the menu bar
    And I open the thread "Draft the release notes for 0.4"
    And I press the mouse's "back" button
    Then the project's subview is "documents"
    And no file or folder panel is open
    When I choose "Show Panels" from the menu bar
    Then the document "app/docs/setup.md" is open beside the list as "preview"

  # The mode picked last is Preview, as the second document left it.
  @projects.documents @file.editor @file.markdown
  Scenario: Clicking a document that's open already leaves it as it is, unsaved typing and all
    Given the project "Photo sync" has the folder "app" holding "docs/pairing.md, docs/setup.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open pairing.md" on the Documents page
    Then the document "app/docs/pairing.md" is open beside the list as "preview"
    When I switch the document to "markdown"
    Then the document "app/docs/pairing.md" is open beside the list as "markdown"
    When I press "Open setup.md" on the Documents page
    And I switch the document to "preview"
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I press "Open pairing.md" on the Documents page
    Then the document "app/docs/pairing.md" is open beside the list as "markdown"
    When I type "Hold both buttons." at the end of the document, without waiting
    And I press "Open pairing.md" on the Documents page
    Then the document "app/docs/pairing.md" is open beside the list as "markdown"
    And "app/docs/pairing.md" on disk ends with "Hold both buttons."

  @projects.documents @file.markdown
  Scenario: A document's links open with no thread to borrow
    Given the project "Photo sync" has the folder "app" holding "docs/guide/pairing.md"
    And "app/docs/links.md" holds only a link to "guide/pairing.md" called "Pairing a phone"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open links.md" on the Documents page
    And I click the words "Pairing a phone" in the file
    Then the document "app/docs/guide/pairing.md" is open beside the list as "preview"

  @projects.documents @folder.pathbar @folder.menu @foundation.filewatch
  Scenario: The folder a document's path bar opens has its menus and stays up to date
    Given the project "Photo sync" has the folder "a-folder-of-its-own/with-more-folders/above-the-one/app" holding "docs/setup.md, docs/.draft.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open setup.md" on the Documents page
    Then the document "app/docs/setup.md" is open beside the list as "preview"
    When I press the control "The folders above these"
    And I choose "with-more-folders" from the panel's open menu
    Then the folder "with-more-folders" is open as a normal panel beside Highlights
    When a file "written-later.md" is made in the folder panel "with-more-folders"
    Then the folder panel "with-more-folders" lists "written-later.md"
    When a file ".hidden.md" is made in the folder panel "with-more-folders"
    And I right-click the visible folder background
    Then exactly one context menu offers "Copy path | Show hidden files"
    When I choose "Show hidden files" from the panel's open menu
    Then the folder panel "with-more-folders" lists ".hidden.md"

  @projects.documents
  Scenario Outline: A double-click on a folder goes into that one, and no further
    Given the project "Photo sync" has the folder "app" holding "docs/guide/phones/pairing.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I double-click "Open guide" on the Documents page, <when>
    Then the Documents page lists "phones/"
    And the Documents page is in "app/docs/guide"

    Examples:
      | when                     |
      | before it draws again    |
      | and it draws in between  |

  @projects.documents
  Scenario: With two folders, I pick which one's documents to see
    Given the project "Walkies" has the folder "app" holding "docs/setup.md"
    And the project "Walkies" has the folder "site" holding "launch.md"
    When I open "Walkies"'s Documents from the sidebar
    Then the Documents page lists "setup.md"
    When I pick the folder "site" on the Documents page
    Then the Documents page is in "site"
    And the Documents page lists "launch.md"

  @projects.documents
  Scenario: A project with no folders says so, and so does a folder that isn't here
    Given the project "Photo sync" has no folders
    When I open "Photo sync"'s Documents from the sidebar
    Then the Documents page says "This project has no folders yet. Add one on the project's page to see its documents here."
    When I open "Walkies"'s Documents from the sidebar
    Then the Documents page says "This folder isn't on this computer."

  @projects.documents
  Scenario: A document written while I was in another app is there when I come back
    Given the project "Photo sync" has the folder "app" holding "docs/setup.md"
    When I open "Photo sync"'s Documents from the sidebar
    Then the Documents page lists "setup.md"
    When "app/docs/notes.md" is written by another app
    And the window is in front
    Then the Documents page lists "notes.md, setup.md"

  @projects.documents @nav.history
  Scenario: Back comes back to Documents, where I left it
    Given the project "Photo sync" has the folder "app" holding "docs/guide/pairing.md"
    When I open "Photo sync"'s Documents from the sidebar
    And I press "Open guide" on the Documents page
    And I press the control "Open Photo sync's Threads"
    Then the project's subview is "threads"
    When I press the mouse's "back" button
    Then the project's subview is "documents"
    And the Documents page is in "app/docs/guide"
