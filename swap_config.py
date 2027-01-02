import re

with open('E:/Workspaces/codeden/6177b64d/packages/contracts/src/project-config.ts', 'r') as f:
    content = f.read()

# Use regex to find and replace the format string lines
# The format has escaped backticks: \\`key\\`: ...
pattern = r"- \\\`sharedCargoTarget\\\`: \\\`true\\\` shares one Cargo target directory across the project.worktrees, so dependencies aren.t rebuilt in each \(false by default\).\n- \\\`gradleBuildCache\\\`: \\\`true\\\` turns on Gradle.s build cache for the project.s checks and setup \(false by default\)."

replacement = "- \\`sharedCargoTarget\\`: \\`true\\` shares one Cargo target directory across the project's worktrees, so dependencies aren't rebuilt in each (false by default).\n- \\`sharedTurbo\\`: \\`true\\` shares one Turbo cache directory across the project's sessions, so TURBO_CACHE_DIR is set to a shared folder (false by default).\n- \\`gradleBuildCache\\`: \\`true\\` turns on Gradle's build cache for the project's checks and setup (false by default)."

new_content = re.sub(pattern, replacement, content)

if new_content == content:
    print('Pattern not matched, trying alternative...')
    # Try simpler approach - just find the position and insert
    # Find "sharedCargoTarget" in the format string section
    fmt_start = content.index('PROJECT_CONFIG_FORMAT')
    fmt_section = content[fmt_start:fmt_start + 5000]
    
    # Find the line with sharedCargoTarget
    match = re.search(r'- \\\`sharedCargoTarget\\\`,', fmt_section)
    if match:
        print('Found in format, position:', match.start())
    else:
        # Try without the trailing comma
        match = re.search(r'- \\\`sharedCargoTarget\\\`', fmt_section)
        if match:
            print('Found sharedCargoTarget in format at', match.start())
        else:
            print('Could not find sharedCargoTarget in format')
else:
    print('Replaced successfully')
    with open('E:/Workspaces/codeden/6177b64d/packages/contracts/src/project-config.ts', 'w') as f:
        f.write(new_content)