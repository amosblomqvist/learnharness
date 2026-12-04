from setuptools import find_namespace_packages, setup

setup(
    name="cli-anything-learnharness",
    version="0.1.0",
    packages=find_namespace_packages(include=["cli_anything.*"], exclude=["*.tests", "*.skills"]),
    package_data={"cli_anything.learnharness": ["skills/SKILL.md"]},
    install_requires=["click>=8.1", "prompt-toolkit>=3", "filelock>=3"],
    entry_points={
        "console_scripts": [
            "cli-anything-learnharness=cli_anything.learnharness.learnharness_cli:main",
        ],
    },
    python_requires=">=3.10",
)
