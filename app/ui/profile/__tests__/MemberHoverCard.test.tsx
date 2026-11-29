import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithIntl as render } from "@/app/lib/i18n/test-utils";

vi.mock("next/image", () => ({
    // eslint-disable-next-line @next/next/no-img-element
    default: (p: { src: string; alt: string; width: number; height: number; className?: string }) => <img src={p.src} alt={p.alt} width={p.width} height={p.height} className={p.className} />,
}));

import { MemberHoverCard, clearMemberCardCache } from "../MemberHoverCard";

const LONG_NAME = "Don Heebie Jeebies the Magnificent of the Seven Seas and Beyond";
const card = {
    memberId: "7",
    name: LONG_NAME,
    pfpUrl: "/pfp/7.jpg",
    levelCompleted: 5,
    mafiaRank: "Capo",
    memberSince: null,
    discordActivity: null,
    crews: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, label: `Crew ${i}`, emoji: null })),
};

describe("MemberHoverCard", () => {
    beforeEach(() => {
        clearMemberCardCache();
        // jsdom reports an all-zero rect, which the card reads as "trigger scrolled out of view".
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 120, left: 100, right: 200, width: 100, height: 20, x: 100, y: 100, toJSON: () => ({}) });
        global.fetch = vi.fn(async () => new Response(JSON.stringify(card), { status: 200 })) as unknown as typeof fetch;
    });

    it("wraps a long name, shows six crews and a 72px avatar", async () => {
        render(
            <MemberHoverCard memberId="7">
                <button type="button">trigger</button>
            </MemberHoverCard>,
        );
        fireEvent.focus(screen.getByText("trigger"));
        await waitFor(() => expect(screen.getByText(LONG_NAME)).toBeInTheDocument(), { timeout: 2000 });
        const name = screen.getByText(LONG_NAME);
        expect(name.className).not.toContain("truncate");
        expect(name.className).toContain("break-words");
        for (let i = 0; i < 6; i++) expect(screen.getByText(`Crew ${i}`)).toBeInTheDocument();
        const img = document.querySelector("img[width='72']");
        expect(img).not.toBeNull();
    });
});
