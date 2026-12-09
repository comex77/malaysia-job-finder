from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from src.config import AppConfig, ProfileConfig, load_config
from src.models import Job, parse_salary_myr
from src.notifier import deliver_notifications
from src.scoring import filter_and_score_jobs
from src.scrapers.gmail_alerts import extract_jobs_from_alert_html
from src.scrapers.hiredly_scraper import parse_hiredly_html
from src.scrapers.jobstreet_scraper import parse_jobstreet_api_payload
from src.scrapers.recruiters_scraper import (
    parse_hays_html,
    parse_michaelpage_html,
    parse_randstad_html,
    parse_venn_recruiter_html,
)
from src.scrapers.talentvis_scraper import parse_talentvis_payload
from src.storage import JobStore, deduplicate_batch


class PipelineTests(unittest.TestCase):
    def test_optional_profile_defaults(self) -> None:
        cfg = load_config("nonexistent-config.yaml")
        self.assertEqual(cfg.delivery.provider, "none")
        self.assertFalse(cfg.profile.has_preferences())

    def test_salary_parsing_myr(self) -> None:
        s_min, s_max, formatted = parse_salary_myr("RM 4,500 - RM 6,500")
        self.assertEqual((s_min, s_max), (4500, 6500))
        self.assertEqual(formatted, "RM 4,500 – RM 6,500/mo")

        s_min2, s_max2, _ = parse_salary_myr("60,000 - 72,000 per annum")
        self.assertEqual((s_min2, s_max2), (5000, 6000))

    def test_dedup_merges_cross_board_listings(self) -> None:
        j1 = Job(
            title="Operations Executive",
            company="Acme Malaysia Sdn Bhd",
            location="Kuala Lumpur",
            url="https://linkedin.com/jobs/view/123",
            source="linkedin",
            description="Short desc",
        )
        j2 = Job(
            title="Operations Executive",
            company="Acme",
            location="Kuala Lumpur, Malaysia",
            url="https://my.jobstreet.com/job/456",
            source="jobstreet",
            description="Much longer description with full responsibilities and hybrid work details.",
            salary_text="4500 - 5500",
        )
        merged = deduplicate_batch([j1, j2])
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0].salary_min, 4500)
        self.assertEqual(len(merged[0].extra_sources), 1)
        self.assertEqual(merged[0].extra_sources[0]["source"], "jobstreet")

    def test_hiredly_parser_filters_irrelevant_boosted(self) -> None:
        payload = {
            "props": {
                "pageProps": {
                    "jobs": [
                        {
                            "title": "Electrical Engineer",
                            "slug": "elec-eng",
                            "boosted": True,
                            "active": True,
                            "expired": False,
                            "salary": "3500 - 4000",
                            "stateRegion": "Selangor",
                            "gptSummary": "Power grid design",
                            "company": {"name": "Grid Co"},
                        },
                        {
                            "title": "Digital Marketing Executive",
                            "slug": "digital-marketing-exec",
                            "boosted": False,
                            "active": True,
                            "expired": False,
                            "salary": "4200 - 5200",
                            "stateRegion": "Kuala Lumpur",
                            "jobType": "Full-Time",
                            "activeAt": "2026-12-07T09:00:00+08:00",
                            "gptSummary": "Hybrid role managing social campaigns.",
                            "skills": ["SEO", "Meta Ads"],
                            "company": {"name": "Bright Media Sdn Bhd"},
                        },
                    ]
                }
            }
        }
        html = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(payload)}</script>'
        jobs = parse_hiredly_html(html, query="marketing")
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0].title, "Digital Marketing Executive")
        self.assertEqual(jobs[0].work_mode, "hybrid")
        self.assertEqual(jobs[0].salary_min, 4200)

    def test_jobstreet_api_parser(self) -> None:
        payload = {
            "data": [
                {
                    "id": "889900",
                    "title": "Project Manager",
                    "companyName": "KL Tech Sdn Bhd",
                    "locations": [{"label": "Petaling Jaya, Selangor"}],
                    "salaryLabel": "RM 7,000 – RM 9,000 per month",
                    "teaser": "Lead agile delivery teams.",
                    "bulletPoints": ["Hybrid work arrangement", "Medical coverage"],
                    "workTypes": ["Full time"],
                    "listingDate": "2026-12-06T12:00:00Z",
                }
            ]
        }
        jobs = parse_jobstreet_api_payload(payload, query="project manager")
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0].url, "https://my.jobstreet.com/job/889900")
        self.assertEqual(jobs[0].work_mode, "hybrid")
        self.assertEqual(jobs[0].salary_max, 9000)

    def test_gmail_alert_html_parser(self) -> None:
        html = """
        <html><body>
          <table>
            <tr><td>
              <a href="https://my.jobstreet.com/job/777111?tracking=abc">Senior Operations Executive</a><br/>
              <span>Sunway Group Sdn Bhd</span><br/>
              <span>Petaling Jaya, Selangor</span><br/>
              <span>RM 5,000 - RM 6,500 per month</span>
            </td></tr>
            <tr><td>
              <a href="https://www.myfuturejobs.gov.my/jobs/554433">Admin &amp; HR Executive</a><br/>
              <span>KL Wellness Hub</span><br/>
              <span>Kuala Lumpur</span>
            </td></tr>
            <tr><td>
              <a href="https://www.ricebowl.my/job/882211">Marketing Executive</a><br/>
              <span>Penang Island Foods</span><br/>
              <span>George Town, Penang</span>
            </td></tr>
            <tr><td>
              <a href="https://www.linkedin.com/jobs/view/999222/?trk=email">Apply Now</a>
            </td></tr>
          </table>
        </body></html>
        """
        jobs = extract_jobs_from_alert_html(html, subject="Daily JobStreet Alert", date_str="2026-12-08")
        self.assertEqual(len(jobs), 3)
        self.assertEqual(jobs[0].source, "jobstreet_alert")
        self.assertEqual(jobs[0].company, "Sunway Group Sdn Bhd")
        self.assertEqual(jobs[0].location, "Selangor, Malaysia")
        self.assertEqual(jobs[0].salary_min, 5000)
        self.assertEqual(jobs[1].source, "myfuturejobs_alert")
        self.assertEqual(jobs[1].location, "Kuala Lumpur, Malaysia")
        self.assertEqual(jobs[2].location, "Penang, Malaysia")

        # Strict KL & Selangor filter keeps JobStreet (Selangor) + MyFutureJobs (KL) and drops Penang
        cfg = AppConfig()
        cfg.search.allowed_locations = ["Kuala Lumpur", "Selangor"]
        filtered = filter_and_score_jobs(jobs, cfg, skip_ai=True)
        self.assertEqual(len(filtered), 2)
        self.assertEqual({j.source for j in filtered}, {"jobstreet_alert", "myfuturejobs_alert"})

    def test_scoring_and_storage_export(self) -> None:
        cfg = AppConfig(
            profile=ProfileConfig(
                target_roles=["Project Manager"],
                preferred_locations=["Kuala Lumpur"],
                exclude_keywords=["intern"],
                min_salary_myr=6000,
            )
        )
        jobs = [
            Job(
                title="Project Manager Intern",
                company="Skip Me",
                location="Kuala Lumpur",
                url="https://example.com/1",
                source="linkedin",
            ),
            Job(
                title="Senior Project Manager",
                company="Great Co",
                location="Kuala Lumpur",
                url="https://example.com/2",
                source="hiredly",
                salary_text="7000 - 8500",
                description="Hybrid work in KLCC",
            ),
        ]
        scored = filter_and_score_jobs(jobs, cfg, skip_ai=True)
        self.assertEqual(len(scored), 1)
        self.assertGreaterEqual(scored[0].score, 85)
        self.assertEqual(deliver_notifications(scored, cfg), 0)

        with tempfile.TemporaryDirectory() as tmp:
            store = JobStore(Path(tmp) / "jobs.db")
            new_c, upd_c = store.upsert_jobs(scored)
            self.assertEqual((new_c, upd_c), (1, 0))
            out_path = store.export_web_json(Path(tmp) / "jobs.json", cfg, {"hiredly": 1})
            store.close()
            exported = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(exported["meta"]["total_jobs"], 1)
            self.assertEqual(exported["jobs"][0]["title"], "Senior Project Manager")

    def test_location_filter_kl_and_selangor_only(self) -> None:
        cfg = AppConfig()
        cfg.search.allowed_locations = ["Kuala Lumpur", "Selangor"]
        jobs = [
            Job("Ops Exec", "Co A", "Kuala Lumpur, Malaysia", "https://ex.com/1", "linkedin"),
            Job("Ops Exec", "Co B", "Petaling Jaya, Malaysia", "https://ex.com/2", "hiredly"),
            Job("Ops Exec", "Co C", "George Town, Penang", "https://ex.com/3", "indeed"),
            Job("Ops Exec", "Co D", "Johor Bahru, Johor", "https://ex.com/4", "indeed"),
        ]
        filtered = filter_and_score_jobs(jobs, cfg, skip_ai=True)
        self.assertEqual(len(filtered), 2)
        self.assertEqual({j.company for j in filtered}, {"Co A", "Co B"})

    def test_malaysia_red_flags_detection(self) -> None:
        cfg = AppConfig()
        jobs = [
            Job(
                title="IT Project Manager (Mandarin Speaking) - 1 Year Contract",
                company="Hays",
                location="Petaling Jaya, Selangor",
                url="https://ex.com/my1",
                source="linkedin",
                description="6 working days per week. Candidate must possess own transport.",
            )
        ]
        scored = filter_and_score_jobs(jobs, cfg, skip_ai=True)
        self.assertEqual(len(scored), 1)
        flags = set(scored[0].red_flags)
        self.assertIn("Mandarin required", flags)
        self.assertIn("Contract role", flags)
        self.assertIn("Recruitment agency", flags)
        self.assertIn("6-day / shift work", flags)
        self.assertIn("Own transport required", flags)

    def test_talentvis_api_parser(self) -> None:
        payload = {
            "data": [
                {
                    "idHashed": "abc123XYZ",
                    "job_title": "Assistant HR Manager",
                    "description": "<p>Hybrid role based in Petaling Jaya.</p>",
                    "responsibilities": "<p>• Manage recruitment</p>",
                    "requirement": "<p>3+ years HR experience</p>",
                    "type_text": "Permanent",
                    "category_detail": ["Human Resources"],
                    "country": {"id": "2", "name": "Malaysia", "currency": "RM"},
                    "salary_from": "6500",
                    "salary_to": "5000",  # Intentionally reversed like live Talentvis data
                    "posted": "Jul 12, 2025, 2:10:29 AM - a year ago",
                    "url_detail": "/en/jobs/abc123XYZ",
                },
                {
                    "idHashed": "penang999",
                    "job_title": "Plant Engineer - Penang",
                    "description": "<p>Located in Bayan Lepas, Penang.</p>",
                    "country": {"id": "2", "name": "Malaysia", "currency": "RM"},
                    "salary_from": "4000",
                    "salary_to": "5500",
                    "posted": "Jul 12, 2025, 2:10:29 AM - a year ago",
                    "url_detail": "/en/jobs/penang999",
                },
            ]
        }
        jobs = parse_talentvis_payload(payload, query="manager")
        self.assertEqual(len(jobs), 2)
        self.assertEqual(jobs[0].source, "talentvis")
        self.assertEqual((jobs[0].salary_min, jobs[0].salary_max), (5000, 6500))
        self.assertEqual(jobs[0].posted_at, "2025-07-12")
        self.assertEqual(jobs[0].location, "Selangor, Malaysia")
        self.assertEqual(jobs[0].work_mode, "hybrid")
        self.assertEqual(jobs[0].url, "https://talentvis.com/en/jobs/abc123XYZ")

        cfg = AppConfig()
        cfg.search.allowed_locations = ["Kuala Lumpur", "Selangor"]
        filtered = filter_and_score_jobs(jobs, cfg, skip_ai=True)
        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered[0].title, "Assistant HR Manager")

    def test_malaysia_recruiters_parsers(self) -> None:
        randstad_html = """
        <ul><li class="cards__item">
          <div class="cards__header"><h3 class="cards__title">
            <a href="/jobs/finance-manager_kuala-lumpur_123/" class="cards__link">finance manager</a>
          </h3></div>
          <ul class="cards__meta">
            <li class="cards__meta-item">kuala lumpur, wilayah persekutuan</li>
            <li class="cards__meta-item">permanent</li>
            <li class="cards__meta-item">RM9,000 - RM11,000 per month</li>
          </ul>
          <div class="cards__description">Hybrid corporate finance role in KL.</div>
        </li></ul>
        """
        r_jobs = parse_randstad_html(randstad_html, query="finance manager")
        self.assertEqual(len(r_jobs), 1)
        self.assertEqual(r_jobs[0].source, "randstad")
        self.assertEqual(r_jobs[0].salary_min, 9000)
        self.assertEqual(r_jobs[0].location, "Kuala Lumpur, Malaysia")

        mp_html = """
        <div class="job-tile search-job-tile">
          <div class="job-title"><h3><a href="/job-detail/hr-bp/ref/1">HR Business Partner</a></h3></div>
          <div class="job-location">Selangor</div>
          <div class="job-contract-type">Permanent</div>
          <div class="job-salary">MYR 8,000 - MYR 10,000</div>
          <div class="job-summary">Lead HR initiatives in Petaling Jaya.</div>
        </div>
        """
        mp_jobs = parse_michaelpage_html(mp_html, query="hr")
        self.assertEqual(len(mp_jobs), 1)
        self.assertEqual(mp_jobs[0].source, "michaelpage")
        self.assertEqual(mp_jobs[0].location, "Selangor, Malaysia")

        venn_html = """
        <ul><li class="job-result-item">
          <div class="job-title"><a href="/job/pm-kl-1">Project Manager - ERP</a></div>
          <ul class="job-info">
            <li class="results-job-location">Kuala Lumpur</li>
            <li class="results-salary">MYR 120,000 - 144,000 (Annual)</li>
            <li class="results-posted-at">Posted 2 hours ago</li>
          </ul>
          <p class="job-description">ERP implementation in KLCC.</p>
        </li></ul>
        """
        amb_jobs = parse_venn_recruiter_html(venn_html, "project manager", "ambition", "Ambition Malaysia", "https://www.ambition.com.my")
        self.assertEqual(len(amb_jobs), 1)
        self.assertEqual(amb_jobs[0].salary_min, 10000)
        self.assertEqual(amb_jobs[0].salary_max, 12000)

        hays_html = """
        <div class="job-container">
          <div class="job-descp">
            <h3><a id="gtm_job_redirecttodetail" href="https://www.hays.com.my/job-detail/afm_1?q=x">Assistant Finance Manager</a></h3>
            <p>Assistant Finance Manager - Up to RM8500 in Kuala Lumpur</p>
          </div>
          <p class="location"><span>Kuala Lumpur</span></p>
        </div>
        """
        hays_jobs = parse_hays_html(hays_html, query="finance manager")
        self.assertEqual(len(hays_jobs), 1)
        self.assertEqual(hays_jobs[0].source, "hays")
        self.assertEqual(hays_jobs[0].salary_max, 8500)


if __name__ == "__main__":
    unittest.main()
