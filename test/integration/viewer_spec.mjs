/* Copyright 2024 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  awaitPromise,
  closePages,
  createPromise,
  getSpanRectFromText,
  kbFocusNext,
  kbFocusPrevious,
  loadAndWait,
  scrollIntoView,
  waitForPageRendered,
} from "./test_utils.mjs";
import { PNG } from "pngjs";

describe("PDF viewer", () => {
  describe("Zoom origin", () => {
    let pages;

    beforeAll(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        "page-width",
        null,
        { page: 2 }
      );
    });

    afterAll(async () => {
      await closePages(pages);
    });

    async function getTextAt(page, pageNumber, coordX, coordY) {
      await page.waitForFunction(
        pageNum =>
          !document.querySelector(
            `.page[data-page-number="${pageNum}"] > .textLayer`
          ).hidden,
        {},
        pageNumber
      );
      return page.evaluate(
        (x, y) => document.elementFromPoint(x, y)?.textContent,
        coordX,
        coordY
      );
    }

    it("supports specifiying a custom origin", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // We use this text span of page 2 because:
          // - it's in the visible area even when zooming at page-width
          // - it's small, so it easily catches if the page moves too much
          // - it's in a "random" position: not near the center of the
          //   viewport, and not near the borders
          const text = "guards";

          const rect = await getSpanRectFromText(page, 2, text);
          const originX = rect.x + rect.width / 2;
          const originY = rect.y + rect.height / 2;

          await page.evaluate(
            origin => {
              window.PDFViewerApplication.pdfViewer.increaseScale({
                scaleFactor: 2,
                origin,
              });
            },
            [originX, originY]
          );
          const textAfterZoomIn = await getTextAt(page, 2, originX, originY);
          expect(textAfterZoomIn)
            .withContext(`In ${browserName}, zoom in`)
            .toBe(text);

          await page.evaluate(
            origin => {
              window.PDFViewerApplication.pdfViewer.decreaseScale({
                scaleFactor: 0.8,
                origin,
              });
            },
            [originX, originY]
          );
          const textAfterZoomOut = await getTextAt(page, 2, originX, originY);
          expect(textAfterZoomOut)
            .withContext(`In ${browserName}, zoom out`)
            .toBe(text);
        })
      );
    });
  });

  describe("Zoom with the mouse wheel", () => {
    let pages;

    beforeAll(async () => {
      pages = await loadAndWait("empty.pdf", ".textLayer .endOfContent", 1000);
    });

    afterAll(async () => {
      await closePages(pages);
    });

    it("must check that we can zoom with the mouse wheel and pressed control key", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.keyboard.down("Control");
          let zoom = 10;
          const zoomGetter = () =>
            page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
          while (zoom > 0.1) {
            await page.mouse.wheel({ deltaY: 100 });
            zoom = await zoomGetter();
          }
          while (zoom < 10) {
            await page.mouse.wheel({ deltaY: -100 });
            zoom = await zoomGetter();
          }
          await page.keyboard.up("Control");
        })
      );
    });
  });

  describe("Zoom commands", () => {
    let pages;

    beforeAll(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterAll(async () => {
      await closePages(pages);
    });

    it("must check that zoom commands don't scroll the document", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          for (let i = 0; i < 10; i++) {
            await page.evaluate(() => window.PDFViewerApplication.zoomIn());
            await page.evaluate(() => window.PDFViewerApplication.zoomReset());
            await page.waitForSelector(
              `.page[data-page-number="1"] .textLayer .endOfContent`
            );
            const scrollTop = await page.evaluate(
              () => document.getElementById("viewerContainer").scrollTop
            );
            expect(scrollTop < 100)
              .withContext(`In ${browserName}`)
              .toBe(true);
          }
        })
      );
    });
  });

  describe("CSS-only zoom", () => {
    function createPromiseForFirstPageRendered(page) {
      return createPromise(page, (resolve, reject) => {
        const controller = new AbortController();
        window.PDFViewerApplication.eventBus.on(
          "pagerendered",
          ({ pageNumber, timestamp }) => {
            if (pageNumber === 1) {
              resolve(timestamp);
              controller.abort();
            }
          },
          { signal: controller.signal }
        );
        setTimeout(reject, 1000, new Error("Timeout"));
      });
    }

    describe("forced (maxCanvasPixels: 0)", () => {
      let pages;

      beforeAll(async () => {
        pages = await loadAndWait(
          "tracemonkey.pdf",
          ".textLayer .endOfContent",
          null,
          null,
          { maxCanvasPixels: 0 }
        );
      });

      afterAll(async () => {
        await closePages(pages);
      });

      it("respects drawing delay when zooming out", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const promise = await createPromiseForFirstPageRendered(page);

            const start = await page.evaluate(() => {
              const startTime = performance.now();
              window.PDFViewerApplication.pdfViewer.decreaseScale({
                drawingDelay: 100,
                scaleFactor: 0.9,
              });
              return startTime;
            });

            const end = await awaitPromise(promise);

            expect(end - start)
              .withContext(`In ${browserName}`)
              .toBeGreaterThanOrEqual(100);
          })
        );
      });

      it("respects drawing delay when zooming in", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const promise = await createPromiseForFirstPageRendered(page);

            const start = await page.evaluate(() => {
              const startTime = performance.now();
              window.PDFViewerApplication.pdfViewer.increaseScale({
                drawingDelay: 100,
                scaleFactor: 1.1,
              });
              return startTime;
            });

            const end = await awaitPromise(promise);

            expect(end - start)
              .withContext(`In ${browserName}`)
              .toBeGreaterThanOrEqual(100);
          })
        );
      });
    });

    describe("triggers when going bigger than maxCanvasPixels", () => {
      let pages;

      const MAX_CANVAS_PIXELS = new Map();

      beforeAll(async () => {
        pages = await loadAndWait(
          "tracemonkey.pdf",
          ".textLayer .endOfContent",
          null,
          null,
          async (page, browserName) => {
            const ratio = await page.evaluate(() => window.devicePixelRatio);
            const maxCanvasPixels = 1_000_000 * ratio ** 2;
            MAX_CANVAS_PIXELS.set(browserName, maxCanvasPixels);

            return { maxCanvasPixels };
          }
        );
      });

      beforeEach(async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            await page.evaluate(() => {
              window.PDFViewerApplication.pdfViewer.currentScale = 0.5;
            });
          })
        );
      });

      afterAll(async () => {
        await closePages(pages);
      });

      function getCanvasSize(page) {
        return page.evaluate(() => {
          const canvas = window.document.querySelector(".canvasWrapper canvas");
          return canvas.width * canvas.height;
        });
      }

      // MAX_CANVAS_PIXELS must be big enough that the originally rendered
      // canvas still has enough space to grow before triggering CSS-only zoom
      it("test correctly configured", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeLessThan(MAX_CANVAS_PIXELS.get(browserName) / 4);
            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeGreaterThan(MAX_CANVAS_PIXELS.get(browserName) / 16);
          })
        );
      });

      it("does not trigger CSS-only zoom below maxCanvasPixels", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const originalCanvasSize = await getCanvasSize(page);
            const factor = 2;

            await page.evaluate(scaleFactor => {
              window.PDFViewerApplication.pdfViewer.increaseScale({
                drawingDelay: 0,
                scaleFactor,
              });
            }, factor);

            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBe(originalCanvasSize * factor ** 2);

            expect(canvasSize)
              .withContext(`In ${browserName}, MAX_CANVAS_PIXELS`)
              .toBeLessThan(MAX_CANVAS_PIXELS.get(browserName));
          })
        );
      });

      it("triggers CSS-only zoom above maxCanvasPixels", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const originalCanvasSize = await getCanvasSize(page);
            const factor = 4;

            await page.evaluate(scaleFactor => {
              window.PDFViewerApplication.pdfViewer.increaseScale({
                drawingDelay: 0,
                scaleFactor,
              });
            }, factor);

            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeLessThan(originalCanvasSize * factor ** 2);

            expect(canvasSize)
              .withContext(`In ${browserName}, <= MAX_CANVAS_PIXELS`)
              .toBeLessThanOrEqual(MAX_CANVAS_PIXELS.get(browserName));

            expect(canvasSize)
              .withContext(`In ${browserName}, > MAX_CANVAS_PIXELS * 0.99`)
              .toBeGreaterThan(MAX_CANVAS_PIXELS.get(browserName) * 0.99);
          })
        );
      });
    });
  });

  describe("Canvas fits the page", () => {
    let pages;

    beforeAll(async () => {
      pages = await loadAndWait(
        "issue18694.pdf",
        ".textLayer .endOfContent",
        "page-width"
      );
    });

    afterAll(async () => {
      await closePages(pages);
    });

    it("must check that canvas perfectly fits the page whatever the zoom level is", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const debug = false;

          // The pdf has a single page with a red background.
          // We set the viewer background to red, because when screenshoting
          // some part of the viewer background can be visible.
          // But here we don't care about the viewer background: we only
          // care about the page background and the canvas default color.

          await page.evaluate(() => {
            document.body.style.background = "#ff0000";
            const toolbar = document.querySelector(".toolbar");
            toolbar.style.display = "none";
          });
          await page.waitForSelector(".toolbar", { visible: false });
          await page.evaluate(() => {
            const p = document.querySelector(`.page[data-page-number="1"]`);
            p.style.border = "none";
          });

          for (let i = 0; ; i++) {
            const handle = await waitForPageRendered(page);
            await page.evaluate(() => window.PDFViewerApplication.zoomOut());
            await awaitPromise(handle);
            await scrollIntoView(page, `.page[data-page-number="1"]`);

            const element = await page.$(`.page[data-page-number="1"]`);
            const png = await element.screenshot({
              type: "png",
              path: debug ? `foo${i}.png` : "",
            });
            const pageImage = PNG.sync.read(Buffer.from(png));
            let buffer = new Uint32Array(pageImage.data.buffer);

            // Search for the first red pixel.
            const j = buffer.indexOf(0xff0000ff);
            buffer = buffer.slice(j);

            expect(buffer.every(x => x === 0xff0000ff))
              .withContext(`In ${browserName}, in the ${i}th zoom in`)
              .toBe(true);

            const currentScale = await page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
            if (currentScale <= 0.1) {
              break;
            }
          }
        })
      );
    });
  });
});

describe("Keyboard navigation (COR-5127)", () => {
  let pages;

  beforeAll(async () => {
    pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
  });

  afterAll(async () => {
    await closePages(pages);
  });

  it("must check that the pages are not Tab stops", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        const tabStops = await page.evaluate(
          () =>
            document.querySelectorAll(
              '#viewerContainer .textLayer[tabindex="0"], #viewerContainer .annotationEditorLayer[tabindex="0"]'
            ).length
        );
        expect(tabStops).withContext(`In ${browserName}`).toEqual(0);

        await page.focus("#secondaryToolbarToggleButton");
        await page.keyboard.press("Tab");
        await page.waitForFunction(
          () =>
            document.activeElement !==
            document.getElementById("secondaryToolbarToggleButton")
        );
        const isInViewer = await page.evaluate(() =>
          document
            .getElementById("viewerContainer")
            .contains(document.activeElement)
        );
        expect(isInViewer).withContext(`In ${browserName}`).toBeFalse();
      })
    );
  });

  it("must check that the pages stay out of the Tab order after an editor tool is turned off", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.click("#editorHighlightButton");
        await page.waitForSelector(".annotationEditorLayer.highlightEditing");
        await page.click("#editorHighlightButton");
        await page.waitForSelector(
          ".annotationEditorLayer:not(.highlightEditing)"
        );
        const tabStops = await page.evaluate(
          () =>
            document.querySelectorAll(
              '#viewerContainer .textLayer[tabindex="0"], #viewerContainer .annotationEditorLayer[tabindex="0"]'
            ).length
        );
        expect(tabStops).withContext(`In ${browserName}`).toEqual(0);
      })
    );
  });

  it("must check that Tab from the open sidebar toggle goes through the sidebar into the thumbnails", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.click("#sidebarToggleButton");
        await page.waitForSelector("#outerContainer.sidebarOpen");
        await page.waitForSelector("#thumbnailView > a");

        await page.focus("#sidebarToggleButton");
        await kbFocusNext(page);
        await page.waitForSelector("#viewThumbnail:focus");
        await kbFocusNext(page);
        await page.waitForSelector(
          '#thumbnailView > a[aria-current="page"]:focus'
        );
      })
    );
  });

  it("must check that Shift+Tab goes back through the sidebar in reverse order", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.focus("#viewFindButton");
        await kbFocusPrevious(page);
        await page.waitForSelector('#thumbnailView > a[tabindex="0"]:focus');
        await kbFocusPrevious(page);
        await page.waitForSelector("#viewThumbnail:focus");
        await kbFocusPrevious(page);
        await page.waitForSelector("#sidebarToggleButton:focus");
        await kbFocusPrevious(page);
        await page.waitForFunction(
          () =>
            !document
              .getElementById("sidebarContainer")
              .contains(document.activeElement)
        );
      })
    );
  });

  it("must check that Tab from the last thumbnail returns to the toolbar", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.focus("#thumbnailView > a:last-of-type");
        await kbFocusNext(page);
        await page.waitForSelector("#viewFindButton:focus");
      })
    );
  });

  it("must check that the thumbnails are one Tab stop moved through with the arrow keys", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        const tabStops = await page.evaluate(
          () =>
            document.querySelectorAll('#thumbnailView > a[tabindex="0"]').length
        );
        expect(tabStops).withContext(`In ${browserName}`).toEqual(1);

        await page.focus("#thumbnailView > a:nth-of-type(1)");
        await page.keyboard.press("ArrowDown");
        await page.waitForSelector("#thumbnailView > a:nth-of-type(2):focus");
        await page.keyboard.press("End");
        await page.waitForSelector("#thumbnailView > a:last-of-type:focus");
        await page.keyboard.press("Home");
        await page.waitForSelector("#thumbnailView > a:first-of-type:focus");
        await page.keyboard.press("ArrowDown");
        await kbFocusNext(page);
        await page.waitForSelector("#viewFindButton:focus");
      })
    );
  });

  it("must check that Enter on a thumbnail opens its page", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.select("#scaleSelect", "page-fit");
        await page.focus("#thumbnailView > a:nth-of-type(3)");
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => window.PDFViewerApplication.page === 3
        );
        await page.waitForSelector('.page[data-page-number="3"]:focus');
      })
    );
  });

  it("must check that a sidebar opened and closed at once stays out of the Tab order", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.evaluate(() =>
          window.PDFViewerApplication.pdfSidebar.close()
        );
        await page.waitForSelector("#outerContainer:not(.sidebarMoving)");
        await page.evaluate(() => {
          const { pdfSidebar } = window.PDFViewerApplication;
          pdfSidebar.open();
          pdfSidebar.close();
        });
        await page.focus("#sidebarToggleButton");
        await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        await page.keyboard.up("Shift");
        await page.waitForFunction(
          () =>
            document.activeElement !==
            document.getElementById("sidebarToggleButton")
        );
        const isInSidebar = await page.evaluate(() =>
          document
            .getElementById("sidebarContainer")
            .contains(document.activeElement)
        );
        expect(isInSidebar).withContext(`In ${browserName}`).toBeFalse();
      })
    );
  });

  it("must check that Escape in the find bar returns focus to the Find button", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.click("#viewFindButton");
        await page.waitForSelector("#findInput", { visible: true });
        await page.focus("#findInput");
        await page.keyboard.press("Escape");
        await page.waitForSelector("#findbar", { hidden: true });
        const focusedId = await page.evaluate(() => document.activeElement.id);
        expect(focusedId)
          .withContext(`In ${browserName}`)
          .toEqual("viewFindButton");
      })
    );
  });

  it("must check that going to a page announces it", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.evaluate(() => {
          const input = document.getElementById("pageNumber");
          input.value = "5";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await page.waitForFunction(
          () => document.getElementById("a11yStatus").textContent !== ""
        );
        const status = await page.evaluate(
          () => document.getElementById("a11yStatus").textContent
        );
        expect(status).withContext(`In ${browserName}`).toContain("5");
        expect(status).withContext(`In ${browserName}`).toContain("14");
      })
    );
  });

  it("must check that the thumbnail images are not read twice", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.evaluate(() =>
          window.PDFViewerApplication.pdfSidebar.open()
        );
        await page.waitForSelector("#thumbnailView img.thumbnailImage");
        const img = await page.evaluate(() => {
          const el = document.querySelector(
            "#thumbnailView img.thumbnailImage"
          );
          return { alt: el.getAttribute("alt"), label: el.ariaLabel };
        });
        expect(img.alt).withContext(`In ${browserName}`).toEqual("");
        expect(img.label).withContext(`In ${browserName}`).toBeNull();
        await page.evaluate(() =>
          window.PDFViewerApplication.pdfSidebar.close()
        );
      })
    );
  });

  it("must check that every group of options has a name", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        const unnamed = await page.evaluate(() =>
          Array.from(document.querySelectorAll('[role="radiogroup"]'))
            .filter(group => !group.getAttribute("aria-label"))
            .map(group => group.id)
        );
        expect(unnamed).withContext(`In ${browserName}`).toEqual([]);
      })
    );
  });

  it("must check that the page has no password field until a password is asked", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        const passwordFields = await page.evaluate(
          () => document.querySelectorAll('input[type="password"]').length
        );
        expect(passwordFields).withContext(`In ${browserName}`).toEqual(0);
      })
    );
  });

  it("must check that the password field is a text field again after the dialog closes", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.evaluate(() => {
          const { passwordPrompt } = window.PDFViewerApplication;
          passwordPrompt.setUpdateCallback(() => {}, 1);
          passwordPrompt.open();
        });
        await page.waitForSelector('#passwordDialog input[type="password"]');
        await page.click("#passwordCancel");
        await page.waitForSelector("#passwordDialog", { hidden: true });
        await page.waitForFunction(
          () => !document.querySelector('input[type="password"]')
        );
      })
    );
  });

  it("must check that closing the sidebar from inside it moves focus to the sidebar toggle", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.evaluate(() =>
          window.PDFViewerApplication.pdfSidebar.open()
        );
        await page.waitForSelector("#outerContainer.sidebarOpen");
        await page.waitForSelector("#thumbnailView > a");
        await page.focus('#thumbnailView > a[tabindex="0"]');
        await page.evaluate(() =>
          window.PDFViewerApplication.pdfSidebar.close()
        );
        await page.waitForSelector("#sidebarToggleButton:focus");
      })
    );
  });

  it("must check that an invalid page number is not announced", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        const requested = await page.evaluate(() => {
          const { l10n } = window.PDFViewerApplication;
          const ids = [];
          const get = l10n.get.bind(l10n);
          l10n.get = (id, ...args) => {
            ids.push(id);
            return get(id, ...args);
          };
          const input = document.getElementById("pageNumber");
          input.value = "999";
          input.dispatchEvent(new Event("change", { bubbles: true }));
          l10n.get = get;
          return ids;
        });
        expect(requested)
          .withContext(`In ${browserName}`)
          .not.toContain("pdfjs-page-announcement");
      })
    );
  });
});

describe("Page announcement with page labels (COR-5127)", () => {
  let pages;

  beforeAll(async () => {
    pages = await loadAndWait("bug793632.pdf", "#viewer .page");
  });

  afterAll(async () => {
    await closePages(pages);
  });

  it("must check that going to a page announces its label", async () => {
    await Promise.all(
      pages.map(async ([browserName, page]) => {
        await page.waitForFunction(
          () => window.PDFViewerApplication.pdfViewer.currentPageLabel === "i"
        );
        await page.evaluate(() => {
          const input = document.getElementById("pageNumber");
          input.value = "ii";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await page.waitForFunction(
          () => document.getElementById("a11yStatus").textContent !== ""
        );
        const status = await page.evaluate(() =>
          document
            .getElementById("a11yStatus")
            .textContent.replaceAll(/[\u2068\u2069]/g, "")
        );
        expect(status).withContext(`In ${browserName}`).toEqual("Page ii of 4");
      })
    );
  });
});
