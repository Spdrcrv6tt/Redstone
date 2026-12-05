"""Tiny CLI: python greet.py NAME"""
import argparse


def greeting(name):
    return f"Hello, {name}!"


def main(argv=None):
    p = argparse.ArgumentParser(description="Greet someone.")
    p.add_argument("name")
    args = p.parse_args(argv)
    print(greeting(args.name))


if __name__ == "__main__":
    main()
