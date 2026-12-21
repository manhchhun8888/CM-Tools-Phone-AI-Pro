"""Admin-only CLI tool to generate CM Tools AI Pro activation keys."""
import argparse
from app.auth import generate_admin_key


def main() -> None:
    parser = argparse.ArgumentParser(description="CM Tools AI Pro — Admin Key Generator")
    parser.add_argument("--hours", type=int, default=0, help="Valid duration in hours")
    parser.add_argument("--days", type=int, default=0, help="Valid duration in days")
    parser.add_argument("--months", type=int, default=0, help="Valid duration in months (30 days each)")
    parser.add_argument("--years", type=int, default=0, help="Valid duration in years (365 days each)")
    parser.add_argument("--lifetime", action="store_true", help="Lifetime key (never expires)")
    args = parser.parse_args()

    if not any([args.hours, args.days, args.months, args.years, args.lifetime]):
        args.days = 30

    key = generate_admin_key(
        hours_valid=args.hours,
        days_valid=args.days,
        months_valid=args.months,
        years_valid=args.years,
        lifetime=args.lifetime,
    )
    print(f"\nGenerated Admin Key: {key}\n")


if __name__ == "__main__":
    main()
